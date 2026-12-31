begin;

alter table public.deliveries
  drop constraint if exists deliveries_payment_method_check,
  add constraint deliveries_payment_method_check
    check (payment_method in ('transferencia', 'contra_entrega', 'wompi'));

alter table public.deliveries
  drop constraint if exists deliveries_payment_status_check,
  add constraint deliveries_payment_status_check
    check (payment_status in ('pending', 'paid', 'cash_on_delivery', 'confirmed', 'not_required'));

create table if not exists public.store_payment_integrations (
  store_id uuid primary key references public.stores(id) on delete cascade,
  provider text not null default 'wompi' check (provider = 'wompi'),
  public_key text not null,
  integrity_secret_id uuid not null,
  webhook_secret_id uuid not null,
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.store_payment_integrations enable row level security;
revoke all on public.store_payment_integrations from public, anon, authenticated;
grant select, insert, update, delete on public.store_payment_integrations to service_role;

create table if not exists public.store_payment_transactions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  provider text not null check (provider = 'wompi'),
  payment_reference text not null unique,
  provider_transaction_id text,
  amount_in_cents bigint not null check (amount_in_cents > 0),
  fee_in_cents bigint not null default 0 check (fee_in_cents >= 0),
  currency text not null default 'COP' check (currency = 'COP'),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'voided', 'expired')),
  raw_payload_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint store_payment_transactions_delivery_store_fk
    foreign key (store_id, delivery_id)
    references public.deliveries(store_id, id) on delete cascade
);

create unique index if not exists store_payment_transactions_one_pending_per_delivery
  on public.store_payment_transactions(delivery_id)
  where status = 'pending';

create unique index if not exists store_payment_transactions_provider_transaction_idx
  on public.store_payment_transactions(provider, provider_transaction_id)
  where provider_transaction_id is not null;

create index if not exists store_payment_transactions_store_created_idx
  on public.store_payment_transactions(store_id, created_at desc);

alter table public.store_payment_transactions enable row level security;
revoke all on public.store_payment_transactions from public, anon, authenticated;
grant select, insert, update, delete on public.store_payment_transactions to service_role;

create or replace function public.save_store_wompi_credentials(
  p_store_id uuid,
  p_public_key text,
  p_integrity_secret text,
  p_webhook_secret text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, vault, pg_temp
as $$
declare
  v_public_key text := trim(coalesce(p_public_key, ''));
  v_integrity_secret text := trim(coalesce(p_integrity_secret, ''));
  v_webhook_secret text := trim(coalesce(p_webhook_secret, ''));
  v_integrity_id uuid;
  v_webhook_id uuid;
begin
  if auth.uid() is null or not coalesce(public.is_store_admin(p_store_id), false) then
    raise exception 'Solo un administrador de esta tienda puede configurar su pasarela.';
  end if;
  if v_public_key !~ '^pub_(test|prod)_[A-Za-z0-9_-]+$' then
    raise exception 'La clave pública de Wompi no tiene un formato válido.';
  end if;

  select integration.integrity_secret_id, integration.webhook_secret_id
  into v_integrity_id, v_webhook_id
  from public.store_payment_integrations integration
  where integration.store_id = p_store_id
    and integration.provider = 'wompi'
  for update;

  if not found then
    if v_integrity_secret = '' or v_webhook_secret = '' then
      raise exception 'Ingresa la firma de integridad y el secreto de eventos para activar Wompi.';
    end if;
    v_integrity_id := vault.create_secret(
      v_integrity_secret,
      'store-wompi-integrity-' || p_store_id::text,
      'Firma de integridad de checkout para una tienda NTW'
    );
    v_webhook_id := vault.create_secret(
      v_webhook_secret,
      'store-wompi-events-' || p_store_id::text,
      'Verificación de eventos Wompi para una tienda NTW'
    );
    insert into public.store_payment_integrations (
      store_id, provider, public_key, integrity_secret_id, webhook_secret_id, enabled, updated_at
    ) values (
      p_store_id, 'wompi', v_public_key, v_integrity_id, v_webhook_id, true, now()
    );
  else
    if v_integrity_secret <> '' then
      perform vault.update_secret(
        v_integrity_id, v_integrity_secret,
        'store-wompi-integrity-' || p_store_id::text,
        'Firma de integridad de checkout para una tienda NTW',
        null
      );
    end if;
    if v_webhook_secret <> '' then
      perform vault.update_secret(
        v_webhook_id, v_webhook_secret,
        'store-wompi-events-' || p_store_id::text,
        'Verificación de eventos Wompi para una tienda NTW',
        null
      );
    end if;
    update public.store_payment_integrations
    set public_key = v_public_key, enabled = true, updated_at = now()
    where store_id = p_store_id and provider = 'wompi';
  end if;
  return true;
end;
$$;

create or replace function public.get_store_wompi_credentials(p_store_id uuid)
returns table (public_key text, integrity_secret text, webhook_secret text)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, vault, auth, pg_temp
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Acceso de servicio requerido.';
  end if;
  return query
  select integration.public_key,
         integrity.decrypted_secret,
         webhook.decrypted_secret
  from public.store_payment_integrations integration
  join vault.decrypted_secrets integrity on integrity.id = integration.integrity_secret_id
  join vault.decrypted_secrets webhook on webhook.id = integration.webhook_secret_id
  where integration.store_id = p_store_id
    and integration.provider = 'wompi'
    and integration.enabled;
end;
$$;

create or replace function public.get_store_wompi_configuration_status(p_store_id uuid)
returns table (configured boolean)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null or not coalesce(public.is_store_admin(p_store_id), false) then
    raise exception 'Solo un administrador de esta tienda puede consultar su pasarela.';
  end if;
  return query
  select exists (
    select 1
    from public.store_payment_integrations integration
    where integration.store_id = p_store_id
      and integration.provider = 'wompi'
      and integration.enabled
  );
end;
$$;

create or replace function public.get_public_store_payment_settings(p_store_slug text)
returns table (
  payment_provider text,
  payment_account text,
  payment_instructions text,
  payment_receipt_whatsapp boolean,
  payment_qr_url text,
  payment_manual_enabled boolean,
  payment_online_enabled boolean,
  payment_fee_percent numeric,
  payment_fee_fixed_cop numeric,
  payment_link text
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select store.payment_provider,
         coalesce(store.payment_config ->> 'account', ''),
         coalesce(store.payment_config ->> 'instructions', ''),
         case
           when jsonb_typeof(store.payment_config -> 'receipt_whatsapp') = 'boolean'
             then (store.payment_config ->> 'receipt_whatsapp')::boolean
           else true
         end,
         coalesce(store.payment_config ->> 'qr_image_url', ''),
         case
           when jsonb_typeof(store.payment_config -> 'manual_enabled') = 'boolean'
             then (store.payment_config ->> 'manual_enabled')::boolean
           else true
         end,
         store.payment_provider = 'wompi' and exists (
           select 1
           from public.store_payment_integrations integration
           where integration.store_id = store.id
             and integration.provider = 'wompi'
             and integration.enabled
         ),
         case
           when coalesce(store.payment_config ->> 'online_fee_percent', '') ~ '^[0-9]+([.][0-9]+)?$'
             then least(20, (store.payment_config ->> 'online_fee_percent')::numeric)
           else 0
         end,
         case
           when coalesce(store.payment_config ->> 'online_fee_fixed_cop', '') ~ '^[0-9]+([.][0-9]+)?$'
             then least(100000, (store.payment_config ->> 'online_fee_fixed_cop')::numeric)
           else 0
         end,
         case when store.payment_provider = 'bold' then store.public_payment_link else null end
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and store.catalog_public_published
    and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until >= now());
$$;

create or replace function public.create_public_delivery_v3(
  p_store_slug text,
  p_customer_name text,
  p_customer_phone text,
  p_sale_type text,
  p_items jsonb,
  p_fulfillment_type text,
  p_payment_method text,
  p_zone_id uuid,
  p_address text,
  p_customer_lat numeric,
  p_customer_lng numeric,
  p_notes text,
  p_pickup_point_id uuid,
  p_customer_location_mode text,
  p_customer_reference text
)
returns table (
  tracking_code text,
  quote_number text,
  order_total numeric,
  estimated_fee numeric,
  fulfillment_type text,
  zone_name text,
  payment_method text,
  quote_items jsonb,
  notes text,
  payment_status text,
  pickup_point_id uuid,
  pickup_point_label text,
  pickup_address text,
  pickup_latitude numeric,
  pickup_longitude numeric
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_provider text;
  v_delivery record;
begin
  if coalesce(p_payment_method, '') not in ('transferencia', 'contra_entrega', 'wompi') then
    raise exception 'Método de pago no válido.';
  end if;
  select store.id, store.payment_provider
  into v_store_id, v_provider
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and store.catalog_public_published
    and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until >= now());
  if v_store_id is null then
    raise exception 'La tienda no existe, está inactiva o no publica el catálogo.';
  end if;
  if p_payment_method = 'wompi' and (
    v_provider <> 'wompi'
    or not exists (
      select 1 from public.store_payment_integrations integration
      where integration.store_id = v_store_id
        and integration.provider = 'wompi'
        and integration.enabled
    )
  ) then
    raise exception 'El checkout virtual de esta tienda no está configurado.';
  end if;

  select * into v_delivery
  from public.create_public_delivery_v2(
    p_store_slug, p_customer_name, p_customer_phone, p_sale_type, p_items,
    p_fulfillment_type,
    case when p_payment_method = 'wompi' then 'transferencia' else p_payment_method end,
    p_zone_id, p_address, p_customer_lat, p_customer_lng, p_notes,
    p_pickup_point_id, p_customer_location_mode, p_customer_reference
  );

  update public.deliveries delivery
  set payment_method = p_payment_method,
      payment_mode = case when p_payment_method = 'contra_entrega' then 'cod' else 'prepaid' end,
      updated_at = now()
  where delivery.store_id = v_store_id
    and delivery.tracking_code = v_delivery.tracking_code
    and delivery.customer_user_id = auth.uid();
  if not found then
    raise exception 'No se pudo asociar el método de pago con el pedido.';
  end if;

  return query select
    v_delivery.tracking_code,
    v_delivery.quote_number,
    v_delivery.order_total,
    v_delivery.estimated_fee,
    v_delivery.fulfillment_type,
    v_delivery.zone_name,
    p_payment_method,
    v_delivery.quote_items,
    v_delivery.notes,
    v_delivery.payment_status,
    v_delivery.pickup_point_id,
    v_delivery.pickup_point_label,
    v_delivery.pickup_address,
    v_delivery.pickup_latitude,
    v_delivery.pickup_longitude;
end;
$$;

create or replace function public.reconcile_store_wompi_payment(
  p_payment_reference text,
  p_provider_transaction_id text,
  p_amount_in_cents bigint,
  p_currency text,
  p_status text,
  p_raw_payload_hash text
)
returns table (applied boolean, payment_status text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_payment public.store_payment_transactions%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Acceso de servicio requerido.';
  end if;
  if p_status not in ('approved', 'rejected', 'voided', 'expired') then
    raise exception 'Estado final del pago no válido.';
  end if;

  select * into v_payment
  from public.store_payment_transactions payment
  where payment.payment_reference = trim(coalesce(p_payment_reference, ''))
    and payment.provider = 'wompi'
  for update;
  if not found then
    raise exception 'Referencia de pago no encontrada.';
  end if;
  if v_payment.amount_in_cents <> p_amount_in_cents
    or v_payment.currency <> upper(coalesce(p_currency, '')) then
    raise exception 'Monto o moneda del pago no coincide.';
  end if;
  if v_payment.status <> 'pending' then
    return query select false, v_payment.status;
    return;
  end if;

  update public.store_payment_transactions
  set status = p_status,
      provider_transaction_id = nullif(trim(coalesce(p_provider_transaction_id, '')), ''),
      raw_payload_hash = p_raw_payload_hash,
      updated_at = now()
  where id = v_payment.id;

  if p_status = 'approved' then
    update public.deliveries delivery
    set payment_status = 'paid', payment_confirmed_at = now(), updated_at = now()
    where delivery.id = v_payment.delivery_id
      and delivery.store_id = v_payment.store_id
      and delivery.payment_method = 'wompi'
      and delivery.payment_status = 'pending';
    if not found then
      raise exception 'El pedido ya no está pendiente de este pago.';
    end if;
  end if;

  return query select true, p_status;
end;
$$;

revoke all on function public.save_store_wompi_credentials(uuid, text, text, text) from public, anon;
revoke all on function public.get_store_wompi_credentials(uuid) from public, anon, authenticated;
revoke all on function public.get_store_wompi_configuration_status(uuid) from public, anon;
revoke all on function public.get_public_store_payment_settings(text) from public;
revoke all on function public.create_public_delivery_v3(text, text, text, text, jsonb, text, text, uuid, text, numeric, numeric, text, uuid, text, text) from public, anon;
revoke all on function public.reconcile_store_wompi_payment(text, text, bigint, text, text, text) from public, anon, authenticated;

grant execute on function public.save_store_wompi_credentials(uuid, text, text, text) to authenticated;
grant execute on function public.get_store_wompi_credentials(uuid) to service_role;
grant execute on function public.get_store_wompi_configuration_status(uuid) to authenticated;
grant execute on function public.get_public_store_payment_settings(text) to anon, authenticated;
grant execute on function public.create_public_delivery_v3(text, text, text, text, jsonb, text, text, uuid, text, numeric, numeric, text, uuid, text, text) to authenticated;
grant execute on function public.reconcile_store_wompi_payment(text, text, bigint, text, text, text) to service_role;

notify pgrst, 'reload schema';
commit;
