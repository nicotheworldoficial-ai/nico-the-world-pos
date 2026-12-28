-- BORRADOR NO EJECUTADO: negociación de tarifa, aprobación del cliente,
-- trazabilidad y vinculación por correo para domiciliarios propios.
-- Requiere revisión de schema/RLS antes de aplicar.

create extension if not exists pgcrypto;

alter table public.deliveries
  drop constraint if exists deliveries_status_check;

alter table public.deliveries
  add column if not exists shipping_scope text not null default 'local'
    check (shipping_scope in ('local', 'national')),
  add column if not exists external_carrier text not null default '',
  add column if not exists external_tracking_code text not null default '',
  add column if not exists payment_status text not null default 'pending'
    check (payment_status in ('pending', 'confirmed', 'not_required')),
  add column if not exists payment_confirmed_at timestamptz,
  add column if not exists customer_approved_at timestamptz,
  add column if not exists ready_for_pickup_at timestamptz,
  add column if not exists approval_token_hash text;

alter table public.deliveries
  add constraint deliveries_status_check
  check (status in (
    'pendiente', 'pendiente_asignacion', 'asignado', 'esperando_tarifa',
    'contraoferta_recibida', 'esperando_aprobacion_cliente', 'esperando_pago',
    'listo_para_recoger', 'en_camino', 'entregado', 'cancelado', 'rechazado'
  ));

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.deliveries'::regclass
      and conname = 'deliveries_store_id_id_unique'
  ) then
    alter table public.deliveries
      add constraint deliveries_store_id_id_unique unique (store_id, id);
  end if;
end
$$;

create table if not exists public.delivery_fee_offers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  delivery_id uuid not null,
  courier_id uuid not null,
  proposed_fee numeric(14,2) not null check (proposed_fee >= 0),
  counteroffer_fee numeric(14,2) check (counteroffer_fee is null or counteroffer_fee >= 0),
  status text not null default 'requested'
    check (status in ('requested', 'accepted', 'countered', 'rejected', 'expired')),
  requested_by uuid references auth.users(id),
  responded_by uuid references auth.users(id),
  requested_at timestamptz not null default now(),
  responded_at timestamptz,
  customer_approved_at timestamptz,
  approval_token_hash text,
  unique (store_id, delivery_id, courier_id),
  foreign key (store_id, delivery_id)
    references public.deliveries(store_id, id) on delete cascade,
  foreign key (store_id, courier_id)
    references public.couriers(store_id, id) on delete restrict
);

create table if not exists public.delivery_status_events (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  delivery_id uuid not null,
  status text not null,
  actor_user_id uuid references auth.users(id),
  actor_role text not null check (actor_role in ('owner', 'admin', 'staff', 'courier', 'customer', 'system')),
  note text not null default '',
  created_at timestamptz not null default now(),
  foreign key (store_id, delivery_id)
    references public.deliveries(store_id, id) on delete cascade
);

create index if not exists delivery_fee_offers_store_delivery_idx
  on public.delivery_fee_offers(store_id, delivery_id, status);
create index if not exists delivery_status_events_store_delivery_idx
  on public.delivery_status_events(store_id, delivery_id, created_at desc);

alter table public.delivery_fee_offers enable row level security;
alter table public.delivery_status_events enable row level security;

revoke all on table public.delivery_fee_offers, public.delivery_status_events
  from public, anon, authenticated;
grant select on table public.delivery_fee_offers, public.delivery_status_events
  to authenticated;

drop policy if exists "delivery_fee_offers_staff_or_courier_select"
  on public.delivery_fee_offers;
create policy "delivery_fee_offers_staff_or_courier_select"
on public.delivery_fee_offers for select to authenticated
using (
  public.is_store_staff(store_id)
  or exists (
    select 1
    from public.couriers courier
    where courier.id = delivery_fee_offers.courier_id
      and courier.store_id = delivery_fee_offers.store_id
      and courier.user_id = auth.uid()
      and courier.active
  )
);

drop policy if exists "delivery_status_events_staff_or_courier_select"
  on public.delivery_status_events;
create policy "delivery_status_events_staff_or_courier_select"
on public.delivery_status_events for select to authenticated
using (
  public.is_store_staff(store_id)
  or exists (
    select 1
    from public.deliveries delivery
    join public.couriers courier on courier.id = delivery.courier_id
    where delivery.id = delivery_status_events.delivery_id
      and delivery.store_id = delivery_status_events.store_id
      and courier.store_id = delivery.store_id
      and courier.user_id = auth.uid()
      and courier.active
  )
);

create or replace function public.link_courier_email(
  p_courier_id uuid,
  p_email text
)
returns table (courier_id uuid, user_id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_user_id uuid;
begin
  select courier.store_id into v_store_id
  from public.couriers courier
  where courier.id = p_courier_id;
  if v_store_id is null or not public.is_store_admin(v_store_id) then
    raise exception 'Solo el dueño/admin de esta tienda puede vincular domiciliarios';
  end if;
  select u.id into v_user_id
  from auth.users u
  where lower(coalesce(u.email,'')) = lower(trim(p_email))
    and u.email_confirmed_at is not null
  limit 1;
  if v_user_id is null then
    raise exception 'El correo no existe o todavía no está confirmado';
  end if;
  update public.couriers courier
  set user_id = v_user_id
  where courier.id = p_courier_id
    and courier.store_id = v_store_id;
  if not found then
    raise exception 'Domiciliario no encontrado';
  end if;
  return query select p_courier_id, v_user_id;
end;
$$;

create or replace function public.request_delivery_fee(
  p_store_id uuid,
  p_delivery_id uuid,
  p_courier_id uuid,
  p_proposed_fee numeric
)
returns table (offer_id uuid, status text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_offer_id uuid;
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'Solo el staff de esta tienda puede solicitar tarifa';
  end if;
  if p_proposed_fee is null or p_proposed_fee < 0 then
    raise exception 'Tarifa propuesta no válida';
  end if;
  insert into public.delivery_fee_offers (
    store_id, delivery_id, courier_id, proposed_fee, requested_by, status
  )
  values (
    p_store_id, p_delivery_id, p_courier_id, p_proposed_fee, auth.uid(), 'requested'
  )
  on conflict (store_id, delivery_id, courier_id)
  do update set
    proposed_fee = excluded.proposed_fee,
    counteroffer_fee = null,
    status = 'requested',
    requested_by = auth.uid(),
    requested_at = now(),
    responded_by = null,
    responded_at = null
  returning id into v_offer_id;
  update public.deliveries
  set status = 'esperando_tarifa', updated_at = now()
  where id = p_delivery_id and store_id = p_store_id;
  insert into public.delivery_status_events (
    store_id, delivery_id, status, actor_user_id, actor_role, note
  ) values (
    p_store_id, p_delivery_id, 'esperando_tarifa', auth.uid(), 'staff',
    'Tarifa solicitada al domiciliario'
  );
  return query select v_offer_id, 'requested'::text;
end;
$$;

create or replace function public.reply_delivery_fee(
  p_store_slug text,
  p_delivery_id uuid,
  p_action text,
  p_counteroffer_fee numeric default null
)
returns table (offer_id uuid, status text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
  v_offer_id uuid;
  v_status text;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until > now());
  if v_store_id is null then raise exception 'Tienda no disponible'; end if;
  select courier.id into v_courier_id
  from public.couriers courier
  where courier.store_id = v_store_id
    and courier.user_id = auth.uid()
    and courier.active;
  if v_courier_id is null then
    raise exception 'No tienes un perfil de domiciliario activo para esta tienda';
  end if;
  if p_action not in ('accept', 'counter', 'reject') then
    raise exception 'Respuesta de tarifa no válida';
  end if;
  if p_action = 'counter' and (p_counteroffer_fee is null or p_counteroffer_fee < 0) then
    raise exception 'Contraoferta no válida';
  end if;
  v_status := case p_action
    when 'accept' then 'accepted'
    when 'counter' then 'countered'
    else 'rejected'
  end;
  update public.delivery_fee_offers offer
  set status = v_status,
      counteroffer_fee = case when p_action = 'counter' then p_counteroffer_fee else null end,
      responded_by = auth.uid(),
      responded_at = now()
  where offer.store_id = v_store_id
    and offer.delivery_id = p_delivery_id
    and offer.courier_id = v_courier_id
    and offer.status = 'requested'
  returning offer.id into v_offer_id;
  if v_offer_id is null then
    raise exception 'No hay una solicitud de tarifa pendiente';
  end if;
  update public.deliveries
  set status = case
        when p_action = 'counter' then 'contraoferta_recibida'
        when p_action = 'accept' then 'esperando_aprobacion_cliente'
        else 'rechazado'
      end,
      final_fee = case when p_action = 'accept' then offer.proposed_fee else final_fee end,
      updated_at = now()
  from public.delivery_fee_offers offer
  where deliveries.id = p_delivery_id
    and deliveries.store_id = v_store_id
    and offer.id = v_offer_id;
  insert into public.delivery_status_events (
    store_id, delivery_id, status, actor_user_id, actor_role, note
  ) values (
    v_store_id, p_delivery_id,
    case when p_action = 'counter' then 'contraoferta_recibida'
         when p_action = 'accept' then 'esperando_aprobacion_cliente'
         else 'rechazado' end,
    auth.uid(), 'courier', 'Respuesta de tarifa del domiciliario'
  );
  return query select v_offer_id, v_status;
end;
$$;

create or replace function public.approve_delivery_fee(
  p_store_slug text,
  p_tracking_code text,
  p_approval_token text,
  p_fee numeric
)
returns table (tracking_code text, status text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_delivery_id uuid;
  v_expected_hash text;
begin
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until > now());
  if v_store_id is null then raise exception 'Tienda no disponible'; end if;
  select delivery.id, delivery.approval_token_hash
  into v_delivery_id, v_expected_hash
  from public.deliveries delivery
  where delivery.store_id = v_store_id
    and delivery.tracking_code = upper(trim(p_tracking_code))
    and delivery.status = 'esperando_aprobacion_cliente'
    and delivery.final_fee = p_fee;
  if v_delivery_id is null or v_expected_hash is distinct from encode(digest(p_approval_token,'sha256'),'hex') then
    raise exception 'Aprobación no válida';
  end if;
  update public.deliveries
  set final_fee = p_fee,
      customer_approved_at = now(),
      status = 'esperando_pago',
      updated_at = now()
  where id = v_delivery_id and store_id = v_store_id;
  insert into public.delivery_status_events (
    store_id, delivery_id, status, actor_role, note
  ) values (
    v_store_id, v_delivery_id, 'esperando_pago', 'customer',
    'Tarifa aprobada por el cliente'
  );
  return query select upper(trim(p_tracking_code)), 'esperando_pago'::text;
end;
$$;

create or replace function public.confirm_delivery_payment(
  p_store_id uuid,
  p_delivery_id uuid
)
returns table (delivery_id uuid, status text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'Solo el staff de esta tienda puede confirmar el pago';
  end if;
  update public.deliveries
  set payment_status = 'confirmed',
      payment_confirmed_at = now(),
      status = 'listo_para_recoger',
      ready_for_pickup_at = now(),
      updated_at = now()
  where id = p_delivery_id
    and store_id = p_store_id
    and status = 'esperando_pago'
    and customer_approved_at is not null;
  if not found then
    raise exception 'La entrega no está lista para confirmar pago';
  end if;
  insert into public.delivery_status_events (
    store_id, delivery_id, status, actor_user_id, actor_role, note
  ) values (
    p_store_id, p_delivery_id, 'listo_para_recoger', auth.uid(), 'staff',
    'Pago confirmado y recogida habilitada'
  );
  return query select p_delivery_id, 'listo_para_recoger'::text;
end;
$$;

revoke all on function public.link_courier_email(uuid, text) from public;
revoke all on function public.request_delivery_fee(uuid, uuid, uuid, numeric) from public;
revoke all on function public.reply_delivery_fee(text, uuid, text, numeric) from public;
revoke all on function public.approve_delivery_fee(text, text, text, numeric) from public;
revoke all on function public.confirm_delivery_payment(uuid, uuid) from public;
grant execute on function public.link_courier_email(uuid, text) to authenticated;
grant execute on function public.request_delivery_fee(uuid, uuid, uuid, numeric) to authenticated;
grant execute on function public.reply_delivery_fee(text, uuid, text, numeric) to authenticated;
grant execute on function public.approve_delivery_fee(text, text, text, numeric) to anon, authenticated;
grant execute on function public.confirm_delivery_payment(uuid, uuid) to authenticated;
