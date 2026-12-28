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
  add column if not exists approval_token_hash text,
  add column if not exists agreed_fee numeric(14,2) check (agreed_fee is null or agreed_fee >= 0),
  add column if not exists payment_mode text not null default 'prepaid'
    check (payment_mode in ('prepaid', 'cod')),
  add column if not exists cod_amount_collected numeric(14,2) not null default 0
    check (cod_amount_collected >= 0),
  add column if not exists settlement_status text not null default 'unsettled'
    check (settlement_status in ('unsettled', 'pending_review', 'settled'));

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

create table if not exists public.courier_invitations (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  courier_id uuid not null,
  email text not null check (char_length(trim(email)) between 3 and 254),
  token_hash text not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (store_id, courier_id)
    references public.couriers(store_id, id) on delete cascade
);

create table if not exists public.courier_settlement_adjustments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  courier_id uuid not null,
  period_start timestamptz not null,
  period_end timestamptz not null check (period_end > period_start),
  deliveries_count integer not null default 0 check (deliveries_count >= 0),
  fees_total numeric(14,2) not null default 0 check (fees_total >= 0),
  cod_collected_total numeric(14,2) not null default 0 check (cod_collected_total >= 0),
  adjustment_delta numeric(14,2) not null default 0,
  adjustment_reason text not null check (char_length(trim(adjustment_reason)) between 1 and 240),
  net_payout_amount numeric(14,2) not null,
  status text not null default 'pending_review'
    check (status in ('pending_review', 'approved', 'settled', 'rejected')),
  requested_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  settled_at timestamptz,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (store_id, courier_id)
    references public.couriers(store_id, id) on delete restrict
);

create index if not exists delivery_fee_offers_store_delivery_idx
  on public.delivery_fee_offers(store_id, delivery_id, status);
create index if not exists delivery_status_events_store_delivery_idx
  on public.delivery_status_events(store_id, delivery_id, created_at desc);
create index if not exists courier_invitations_store_courier_idx
  on public.courier_invitations(store_id, courier_id, expires_at desc);
create index if not exists courier_settlement_adjustments_store_period_idx
  on public.courier_settlement_adjustments(store_id, courier_id, period_start, period_end);

alter table public.delivery_fee_offers enable row level security;
alter table public.delivery_status_events enable row level security;
alter table public.courier_invitations enable row level security;
alter table public.courier_settlement_adjustments enable row level security;

revoke all on table public.delivery_fee_offers, public.delivery_status_events,
  public.courier_invitations, public.courier_settlement_adjustments
  from public, anon, authenticated;
grant select on table public.delivery_fee_offers, public.delivery_status_events,
  public.courier_settlement_adjustments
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

drop policy if exists "courier_settlement_adjustments_staff_or_courier_select"
  on public.courier_settlement_adjustments;
create policy "courier_settlement_adjustments_staff_or_courier_select"
on public.courier_settlement_adjustments for select to authenticated
using (
  public.is_store_staff(store_id)
  or exists (
    select 1
    from public.couriers courier
    where courier.id = courier_settlement_adjustments.courier_id
      and courier.store_id = courier_settlement_adjustments.store_id
      and courier.user_id = auth.uid()
      and courier.active
  )
);

create or replace function public.enforce_courier_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_limit integer := 1;
  v_count integer;
  v_is_root boolean;
begin
  if new.active = false then
    return new;
  end if;
  select exists (
    select 1
    from public.stores store
    where store.id = new.store_id
      and store.slug = 'nico-the-world'
  ) into v_is_root;
  if public.store_is_pro(new.store_id) or v_is_root then
    v_limit := 20;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.store_id::text || ':couriers', 0));
  select count(*) into v_count
  from public.couriers
  where store_id = new.store_id
    and active = true
    and id is distinct from new.id;
  if v_count >= v_limit then
    raise exception 'Límite de domiciliarios activos alcanzado para este plan (%).', v_limit;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_courier_plan_limit on public.couriers;
create trigger enforce_courier_plan_limit
before insert or update on public.couriers
for each row execute function public.enforce_courier_plan_limit();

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

create or replace function public.create_courier_invitation(
  p_store_id uuid,
  p_courier_id uuid,
  p_email text
)
returns table (invite_token text, expires_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, extensions, pg_temp
as $$
declare
  v_token text;
  v_hash text;
  v_expiry timestamptz := now() + interval '24 hours';
begin
  if auth.uid() is null or not public.is_store_admin(p_store_id) then
    raise exception 'Solo el dueño/admin puede generar invitaciones';
  end if;
  if not exists (
    select 1 from public.couriers courier
    where courier.id = p_courier_id
      and courier.store_id = p_store_id
  ) then
    raise exception 'Domiciliario no encontrado en esta tienda';
  end if;
  if char_length(trim(coalesce(p_email,''))) not between 3 and 254 then
    raise exception 'Correo de invitación no válido';
  end if;
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_hash := encode(digest(v_token,'sha256'),'hex');
  insert into public.courier_invitations (
    store_id, courier_id, email, token_hash, expires_at, created_by
  ) values (
    p_store_id, p_courier_id, lower(trim(p_email)), v_hash, v_expiry, auth.uid()
  );
  return query select v_token, v_expiry;
end;
$$;

create or replace function public.accept_courier_invitation(
  p_store_slug text,
  p_invite_token text
)
returns table (courier_id uuid, store_slug text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
  v_email text;
  v_auth_email text;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until > now());
  if v_store_id is null then raise exception 'Tienda no disponible'; end if;
  select u.email into v_auth_email
  from auth.users u
  where u.id = auth.uid()
    and u.email_confirmed_at is not null;
  if v_auth_email is null then raise exception 'Confirma el correo antes de aceptar la invitación'; end if;
  select invitation.courier_id, invitation.email
  into v_courier_id, v_email
  from public.courier_invitations invitation
  where invitation.store_id = v_store_id
    and invitation.token_hash = encode(digest(p_invite_token,'sha256'),'hex')
    and invitation.expires_at > now()
    and invitation.consumed_at is null;
  if v_courier_id is null or lower(v_email) is distinct from lower(v_auth_email) then
    raise exception 'Invitación no válida, expirada o usada';
  end if;
  update public.couriers courier
  set user_id = auth.uid(),
      active = true
  where courier.id = v_courier_id
    and courier.store_id = v_store_id;
  if not found then raise exception 'Domiciliario no encontrado'; end if;
  update public.courier_invitations invitation
  set consumed_at = now()
  where invitation.store_id = v_store_id
    and invitation.courier_id = v_courier_id
    and invitation.token_hash = encode(digest(p_invite_token,'sha256'),'hex');
  return query select v_courier_id, lower(trim(p_store_slug));
end;
$$;

create or replace function public.revoke_courier_link(
  p_store_id uuid,
  p_courier_id uuid
)
returns table (courier_id uuid, active boolean)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_store_admin(p_store_id) then
    raise exception 'Solo el dueño/admin puede revocar el vínculo';
  end if;
  update public.couriers courier
  set active = false
  where courier.store_id = p_store_id
    and courier.id = p_courier_id;
  if not found then
    raise exception 'Domiciliario no encontrado en esta tienda';
  end if;
  return query
  select p_courier_id, false::boolean;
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
      agreed_fee = case when p_action = 'accept' then offer.proposed_fee else agreed_fee end,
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
      agreed_fee = p_fee,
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
      payment_mode = case when payment_method = 'contra_entrega' then 'cod' else 'prepaid' end,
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

create or replace function public.get_courier_period_summary(
  p_store_slug text,
  p_courier_id uuid default null,
  p_period_start timestamptz default null,
  p_period_end timestamptz default null
)
returns table (
  courier_id uuid,
  deliveries_count bigint,
  fees_total numeric,
  cod_collected_total numeric,
  prepaid_total numeric,
  pending_settlement_count bigint
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until > now());
  if v_store_id is null then raise exception 'Tienda no disponible'; end if;
  if p_courier_id is not null and public.is_store_staff(v_store_id) then
    select courier.id into v_courier_id
    from public.couriers courier
    where courier.id = p_courier_id
      and courier.store_id = v_store_id;
  else
    select courier.id into v_courier_id
    from public.couriers courier
    where courier.store_id = v_store_id
      and courier.user_id = auth.uid()
      and courier.active;
  end if;
  if v_courier_id is null then raise exception 'No tienes acceso a este domiciliario'; end if;
  return query
  select
    v_courier_id,
    count(*) filter (where delivery.status = 'entregado'),
    coalesce(sum(coalesce(delivery.agreed_fee, delivery.final_fee, delivery.estimated_fee)) filter (where delivery.status = 'entregado'),0),
    coalesce(sum(delivery.cod_amount_collected) filter (where delivery.status = 'entregado'),0),
    coalesce(sum(coalesce(delivery.agreed_fee, delivery.final_fee, delivery.estimated_fee)) filter (
      where delivery.status = 'entregado' and delivery.payment_mode = 'prepaid'
    ),0),
    count(*) filter (
      where delivery.status = 'entregado'
        and delivery.settlement_status <> 'settled'
    )
  from public.deliveries delivery
  where delivery.store_id = v_store_id
    and delivery.courier_id = v_courier_id
    and (p_period_start is null or delivery.created_at >= p_period_start)
    and (p_period_end is null or delivery.created_at <= p_period_end);
end;
$$;

create or replace function public.request_courier_settlement_adjustment(
  p_store_id uuid,
  p_courier_id uuid,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_adjustment_delta numeric,
  p_adjustment_reason text,
  p_notes text default ''
)
returns table (adjustment_id uuid, status text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_is_staff boolean := public.is_store_staff(p_store_id);
  v_is_courier boolean;
  v_deliveries_count bigint;
  v_fees_total numeric;
  v_cod_collected_total numeric;
  v_net_payout numeric;
  v_adjustment_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select exists (
    select 1 from public.couriers courier
    where courier.store_id = p_store_id
      and courier.id = p_courier_id
      and courier.user_id = auth.uid()
      and courier.active
  ) into v_is_courier;
  if not v_is_staff and not v_is_courier then
    raise exception 'No tienes acceso a este domiciliario';
  end if;
  if p_period_end <= p_period_start then
    raise exception 'Periodo de liquidación no válido';
  end if;
  if char_length(trim(coalesce(p_adjustment_reason,''))) not between 1 and 240 then
    raise exception 'Motivo de ajuste no válido';
  end if;
  select
    count(*) filter (where delivery.status = 'entregado'),
    coalesce(sum(coalesce(delivery.agreed_fee, delivery.final_fee, delivery.estimated_fee)) filter (where delivery.status = 'entregado'),0),
    coalesce(sum(delivery.cod_amount_collected) filter (where delivery.status = 'entregado'),0)
  into v_deliveries_count, v_fees_total, v_cod_collected_total
  from public.deliveries delivery
  where delivery.store_id = p_store_id
    and delivery.courier_id = p_courier_id
    and delivery.created_at >= p_period_start
    and delivery.created_at <= p_period_end;
  v_net_payout := v_fees_total - v_cod_collected_total + coalesce(p_adjustment_delta,0);
  insert into public.courier_settlement_adjustments (
    store_id, courier_id, period_start, period_end, deliveries_count,
    fees_total, cod_collected_total, adjustment_delta, adjustment_reason,
    net_payout_amount, status, requested_by, notes
  ) values (
    p_store_id, p_courier_id, p_period_start, p_period_end, v_deliveries_count,
    v_fees_total, v_cod_collected_total, coalesce(p_adjustment_delta,0),
    trim(p_adjustment_reason), v_net_payout, 'pending_review', auth.uid(),
    left(trim(coalesce(p_notes,'')),1000)
  ) returning id into v_adjustment_id;
  return query select v_adjustment_id, 'pending_review'::text;
end;
$$;

create or replace function public.approve_courier_settlement(
  p_store_id uuid,
  p_adjustment_id uuid,
  p_status text,
  p_notes text default ''
)
returns table (adjustment_id uuid, status text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_store_admin(p_store_id) then
    raise exception 'Solo el dueño/admin puede aprobar liquidaciones';
  end if;
  if p_status not in ('approved', 'settled', 'rejected') then
    raise exception 'Estado de liquidación no válido';
  end if;
  update public.courier_settlement_adjustments
  set status = p_status,
      approved_by = auth.uid(),
      settled_at = case when p_status = 'settled' then now() else settled_at end,
      notes = left(trim(coalesce(p_notes,'')),1000),
      updated_at = now()
  where id = p_adjustment_id
    and store_id = p_store_id;
  if not found then raise exception 'Ajuste de liquidación no encontrado'; end if;
  return query select p_adjustment_id, p_status;
end;
$$;

revoke all on function public.link_courier_email(uuid, text) from public;
revoke all on function public.request_delivery_fee(uuid, uuid, uuid, numeric) from public;
revoke all on function public.reply_delivery_fee(text, uuid, text, numeric) from public;
revoke all on function public.approve_delivery_fee(text, text, text, numeric) from public;
revoke all on function public.confirm_delivery_payment(uuid, uuid) from public;
revoke all on function public.create_courier_invitation(uuid, uuid, text) from public;
revoke all on function public.accept_courier_invitation(text, text) from public;
revoke all on function public.revoke_courier_link(uuid, uuid) from public;
revoke all on function public.get_courier_period_summary(text, uuid, timestamptz, timestamptz) from public;
revoke all on function public.request_courier_settlement_adjustment(uuid, uuid, timestamptz, timestamptz, numeric, text, text) from public;
revoke all on function public.approve_courier_settlement(uuid, uuid, text, text) from public;
grant execute on function public.link_courier_email(uuid, text) to authenticated;
grant execute on function public.request_delivery_fee(uuid, uuid, uuid, numeric) to authenticated;
grant execute on function public.reply_delivery_fee(text, uuid, text, numeric) to authenticated;
grant execute on function public.approve_delivery_fee(text, text, text, numeric) to anon, authenticated;
grant execute on function public.confirm_delivery_payment(uuid, uuid) to authenticated;
grant execute on function public.create_courier_invitation(uuid, uuid, text) to authenticated;
grant execute on function public.accept_courier_invitation(text, text) to authenticated;
grant execute on function public.revoke_courier_link(uuid, uuid) to authenticated;
grant execute on function public.get_courier_period_summary(text, uuid, timestamptz, timestamptz) to authenticated;
grant execute on function public.request_courier_settlement_adjustment(uuid, uuid, timestamptz, timestamptz, numeric, text, text) to authenticated;
grant execute on function public.approve_courier_settlement(uuid, uuid, text, text) to authenticated;
