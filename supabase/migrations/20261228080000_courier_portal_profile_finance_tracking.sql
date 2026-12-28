alter table public.stores
  add column if not exists pickup_address text not null default '',
  add column if not exists pickup_lat numeric(10,7),
  add column if not exists pickup_lng numeric(10,7);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.stores'::regclass
      and conname = 'stores_pickup_location_coordinates_check'
  ) then
    alter table public.stores
      add constraint stores_pickup_location_coordinates_check
      check (
        (pickup_lat is null and pickup_lng is null)
        or (
          pickup_lat is not null
          and pickup_lng is not null
          and pickup_lat between -90 and 90
          and pickup_lng between -180 and 180
        )
      );
  end if;
end;
$$;

alter table public.delivery_zones
  add column if not exists included_distance_km numeric(8,2) not null default 0,
  add column if not exists distance_rate_per_km numeric(14,2) not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.delivery_zones'::regclass
      and conname = 'delivery_zones_distance_pricing_check'
  ) then
    alter table public.delivery_zones
      add constraint delivery_zones_distance_pricing_check
      check (included_distance_km >= 0 and distance_rate_per_km >= 0);
  end if;
end;
$$;

alter table public.couriers
  add column if not exists availability_status text not null default 'disponible';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.couriers'::regclass
      and conname = 'couriers_availability_status_check'
  ) then
    alter table public.couriers
      add constraint couriers_availability_status_check
      check (availability_status in ('disponible', 'en_ruta', 'no_disponible'));
  end if;
end;
$$;

alter table public.courier_accounts
  add column if not exists contact_phone text,
  add column if not exists updated_at timestamptz not null default now();

alter table public.deliveries
  add column if not exists agreed_fee numeric(14,2),
  add column if not exists settlement_status text not null default 'unsettled',
  add column if not exists settled_at timestamptz,
  add column if not exists delivered_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.deliveries'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%settlement_status%'
  ) then
    alter table public.deliveries
      add constraint deliveries_settlement_status_check
      check (settlement_status in ('unsettled', 'pending_review', 'settled'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.deliveries'::regclass
      and conname = 'deliveries_agreed_fee_check'
  ) then
    alter table public.deliveries
      add constraint deliveries_agreed_fee_check
      check (agreed_fee is null or agreed_fee >= 0);
  end if;
end;
$$;

create or replace function public.set_delivery_delivered_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if new.status = 'entregado' and old.status is distinct from new.status then
    new.delivered_at := coalesce(new.delivered_at, now());
  end if;
  if new.status in ('entregado', 'cancelado', 'rechazado') then
    new.courier_lat := null;
    new.courier_lng := null;
    new.courier_updated_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists set_delivery_delivered_at on public.deliveries;
create trigger set_delivery_delivered_at
before update of status on public.deliveries
for each row execute function public.set_delivery_delivered_at();

create or replace function public.get_public_delivery_options(p_store_slug text)
returns table (
  id uuid,
  name text,
  reference_price numeric,
  description text,
  included_distance_km numeric,
  distance_rate_per_km numeric,
  pickup_address text,
  pickup_lat numeric,
  pickup_lng numeric
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select
    zone.id,
    zone.name,
    zone.reference_price,
    zone.description,
    zone.included_distance_km,
    zone.distance_rate_per_km,
    store.pickup_address,
    store.pickup_lat,
    store.pickup_lng
  from public.delivery_zones zone
  join public.stores store on store.id = zone.store_id
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now())
    and zone.active
  order by zone.name;
$$;

create or replace function public.create_public_delivery(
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
  p_notes text default ''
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
  notes text
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_store_id uuid;
  v_zone_name text;
  v_reference_price numeric(14,2) := 0;
  v_included_distance_km numeric(8,2) := 0;
  v_distance_rate_per_km numeric(14,2) := 0;
  v_pickup_lat numeric(10,7);
  v_pickup_lng numeric(10,7);
  v_distance_km double precision;
  v_fee numeric(14,2) := 0;
  v_tracking_code text;
  v_quote_number text;
  v_total numeric(14,2);
  v_address text := left(trim(coalesce(p_address, '')), 500);
  v_notes text := left(trim(coalesce(p_notes, '')), 500);
begin
  if p_fulfillment_type not in ('pickup', 'delivery') then
    raise exception 'Modalidad de entrega no válida';
  end if;
  if p_payment_method not in ('transferencia', 'contra_entrega') then
    raise exception 'Método de pago no válido';
  end if;
  if (p_customer_lat is null) <> (p_customer_lng is null)
    or p_customer_lat is not null
      and (p_customer_lat not between -90 and 90 or p_customer_lng not between -180 and 180) then
    raise exception 'Ubicación GPS no válida';
  end if;

  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now());
  if v_store_id is null then
    raise exception 'La tienda no existe o está inactiva';
  end if;

  if p_fulfillment_type = 'delivery' then
    if p_zone_id is null or v_address = '' then
      raise exception 'Selecciona una zona y escribe la dirección de entrega';
    end if;
    select
      zone.reference_price,
      zone.name,
      zone.included_distance_km,
      zone.distance_rate_per_km,
      store.pickup_lat,
      store.pickup_lng
    into
      v_reference_price,
      v_zone_name,
      v_included_distance_km,
      v_distance_rate_per_km,
      v_pickup_lat,
      v_pickup_lng
    from public.delivery_zones zone
    join public.stores store on store.id = zone.store_id
    where zone.id = p_zone_id
      and zone.store_id = v_store_id
      and zone.active;
    if not found then
      raise exception 'La zona de entrega ya no está disponible';
    end if;

    v_fee := v_reference_price;
    if p_customer_lat is not null
      and v_pickup_lat is not null
      and v_pickup_lng is not null
      and v_distance_rate_per_km > 0 then
      v_distance_km := 6371 * 2 * asin(sqrt(least(
        1::double precision,
        power(sin(radians((p_customer_lat - v_pickup_lat)::double precision) / 2), 2)
        + cos(radians(v_pickup_lat::double precision))
          * cos(radians(p_customer_lat::double precision))
          * power(sin(radians((p_customer_lng - v_pickup_lng)::double precision) / 2), 2)
      )));
      v_fee := round(
        v_reference_price
        + ceil(greatest(0, v_distance_km - v_included_distance_km::double precision))::numeric
          * v_distance_rate_per_km,
        0
      );
    end if;
  elsif p_zone_id is not null or v_address <> '' then
    raise exception 'La recogida en tienda no debe incluir zona ni dirección';
  end if;

  select quote.quote_number, quote.total
  into v_quote_number, v_total
  from public.submit_store_quote(
    p_store_slug,
    nullif(trim(coalesce(p_customer_name, '')), ''),
    nullif(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), ''),
    p_sale_type,
    p_items,
    v_notes
  ) quote;

  v_tracking_code := 'NTW-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));

  insert into public.deliveries (
    store_id, tracking_code, customer_name, customer_phone, fulfillment_type,
    payment_method, zone_id, estimated_fee, order_total, address,
    customer_lat, customer_lng, notes
  )
  values (
    v_store_id,
    v_tracking_code,
    coalesce(nullif(trim(p_customer_name), ''), 'Cliente'),
    regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'),
    p_fulfillment_type,
    p_payment_method,
    case when p_fulfillment_type = 'delivery' then p_zone_id else null end,
    v_fee,
    v_total,
    v_address,
    p_customer_lat,
    p_customer_lng,
    v_notes
  );

  return query
  select v_tracking_code, v_quote_number, v_total, v_fee, p_fulfillment_type, v_zone_name,
    p_payment_method, quote.quote_items, quote.notes
  from public.store_quotes quote
  where quote.store_id = v_store_id
    and quote.quote_number = v_quote_number;
end;
$$;

create or replace function public.get_delivery_tracking(p_tracking_code text)
returns table (
  status text,
  fulfillment_type text,
  zone_name text,
  courier_name text,
  courier_lat numeric,
  courier_lng numeric,
  courier_updated_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select
    delivery.status,
    delivery.fulfillment_type,
    zone.name,
    courier.name,
    case
      when delivery.status = 'en_camino'
        and delivery.courier_updated_at >= now() - interval '5 minutes'
      then delivery.courier_lat
    end,
    case
      when delivery.status = 'en_camino'
        and delivery.courier_updated_at >= now() - interval '5 minutes'
      then delivery.courier_lng
    end,
    case
      when delivery.status = 'en_camino'
        and delivery.courier_updated_at >= now() - interval '5 minutes'
      then delivery.courier_updated_at
    end
  from public.deliveries delivery
  left join public.delivery_zones zone
    on zone.id = delivery.zone_id and zone.store_id = delivery.store_id
  left join public.couriers courier
    on courier.id = delivery.courier_id and courier.store_id = delivery.store_id
  where delivery.tracking_code = upper(trim(p_tracking_code))
  limit 1;
$$;

create or replace function public.get_courier_profile(p_store_slug text)
returns table (
  courier_id uuid,
  courier_name text,
  contact_phone text,
  vehicle text,
  availability_status text,
  store_name text,
  store_whatsapp text,
  pickup_address text,
  pickup_lat numeric,
  pickup_lng numeric
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;

  return query
  select
    courier.id,
    courier.name,
    coalesce(nullif(account.contact_phone, ''), courier.phone, ''),
    courier.vehicle,
    courier.availability_status,
    store.name,
    store.whatsapp,
    store.pickup_address,
    store.pickup_lat,
    store.pickup_lng
  from public.stores store
  join public.courier_accounts account
    on account.store_id = store.id
    and account.user_id = auth.uid()
    and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id
    and courier.id = account.courier_id
    and courier.user_id = auth.uid()
    and courier.active
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now());

  if not found then
    raise exception 'No tienes un perfil de domiciliario activo para esta tienda';
  end if;
end;
$$;

create or replace function public.courier_stop_delivery_location(
  p_store_slug text,
  p_delivery_id uuid
)
returns table (id uuid)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;

  select store.id, courier.id
  into v_store_id, v_courier_id
  from public.stores store
  join public.courier_accounts account
    on account.store_id = store.id
    and account.user_id = auth.uid()
    and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id
    and courier.id = account.courier_id
    and courier.user_id = auth.uid()
    and courier.active
  where store.slug = lower(trim(p_store_slug));

  if v_courier_id is null then
    raise exception 'No tienes un perfil de domiciliario activo para esta tienda';
  end if;

  return query
  update public.deliveries delivery
  set courier_lat = null,
      courier_lng = null,
      courier_updated_at = null,
      updated_at = now()
  where delivery.id = p_delivery_id
    and delivery.store_id = v_store_id
    and delivery.courier_id = v_courier_id
    and delivery.status = 'en_camino'
  returning delivery.id;

  if not found then
    raise exception 'No se encontró una entrega en ruta para detener la ubicación';
  end if;
end;
$$;

create or replace function public.update_courier_profile(
  p_store_slug text,
  p_contact_phone text,
  p_vehicle text,
  p_availability_status text
)
returns table (
  contact_phone text,
  vehicle text,
  availability_status text
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
  v_phone text := regexp_replace(coalesce(p_contact_phone, ''), '[^0-9]', '', 'g');
  v_vehicle text := left(trim(coalesce(p_vehicle, '')), 100);
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;
  if p_availability_status is null
    or p_availability_status not in ('disponible', 'en_ruta', 'no_disponible') then
    raise exception 'Estado de disponibilidad no válido';
  end if;
  if v_phone <> '' and char_length(v_phone) not between 7 and 20 then
    raise exception 'El WhatsApp debe tener entre 7 y 20 dígitos';
  end if;

  select store.id, courier.id
  into v_store_id, v_courier_id
  from public.stores store
  join public.courier_accounts account
    on account.store_id = store.id
    and account.user_id = auth.uid()
    and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id
    and courier.id = account.courier_id
    and courier.user_id = auth.uid()
    and courier.active
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now())
  for update of courier;

  if v_courier_id is null then
    raise exception 'No tienes un perfil de domiciliario activo para esta tienda';
  end if;

  update public.courier_accounts
  set contact_phone = nullif(v_phone, ''),
      updated_at = now()
  where store_id = v_store_id
    and courier_id = v_courier_id
    and user_id = auth.uid()
    and status = 'active';

  update public.couriers
  set phone = v_phone,
      vehicle = v_vehicle,
      availability_status = p_availability_status
  where store_id = v_store_id
    and id = v_courier_id
    and user_id = auth.uid()
    and active;

  return query select v_phone, v_vehicle, p_availability_status;
end;
$$;

create or replace function public.get_courier_dashboard_deliveries(p_store_slug text)
returns table (
  id uuid,
  tracking_code text,
  customer_name text,
  customer_phone text,
  fulfillment_type text,
  payment_method text,
  estimated_fee numeric,
  final_fee numeric,
  agreed_fee numeric,
  order_total numeric,
  address text,
  customer_lat numeric,
  customer_lng numeric,
  zone_name text,
  status text,
  created_at timestamptz,
  delivered_at timestamptz,
  settlement_status text,
  settled_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;

  return query
  select
    delivery.id,
    delivery.tracking_code,
    delivery.customer_name,
    delivery.customer_phone,
    delivery.fulfillment_type,
    delivery.payment_method,
    delivery.estimated_fee,
    delivery.final_fee,
    delivery.agreed_fee,
    delivery.order_total,
    delivery.address,
    delivery.customer_lat,
    delivery.customer_lng,
    zone.name,
    delivery.status,
    delivery.created_at,
    coalesce(delivery.delivered_at, case when delivery.status = 'entregado' then delivery.updated_at end),
    delivery.settlement_status,
    delivery.settled_at
  from public.stores store
  join public.courier_accounts account
    on account.store_id = store.id
    and account.user_id = auth.uid()
    and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id
    and courier.id = account.courier_id
    and courier.user_id = auth.uid()
    and courier.active
  join public.deliveries delivery
    on delivery.store_id = store.id
    and delivery.courier_id = courier.id
  left join public.delivery_zones zone
    on zone.id = delivery.zone_id and zone.store_id = delivery.store_id
  where store.slug = lower(trim(p_store_slug))
    and (delivery.status in ('asignado', 'en_camino') or delivery.status = 'entregado')
  order by
    case when delivery.status in ('asignado', 'en_camino') then 0 else 1 end,
    coalesce(delivery.delivered_at, delivery.updated_at, delivery.created_at) desc
  limit 50;
end;
$$;

create or replace function public.get_courier_earnings_summary(p_store_slug text)
returns table (
  today_earnings numeric,
  month_earnings numeric,
  pending_payment numeric,
  paid_payment numeric
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
  v_today date := (now() at time zone 'America/Bogota')::date;
  v_month_start date := date_trunc('month', now() at time zone 'America/Bogota')::date;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;

  select store.id, courier.id
  into v_store_id, v_courier_id
  from public.stores store
  join public.courier_accounts account
    on account.store_id = store.id
    and account.user_id = auth.uid()
    and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id
    and courier.id = account.courier_id
    and courier.user_id = auth.uid()
    and courier.active
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now());

  if v_courier_id is null then
    raise exception 'No tienes un perfil de domiciliario activo para esta tienda';
  end if;

  return query
  with completed as (
    select
      coalesce(delivery.agreed_fee, delivery.final_fee, delivery.estimated_fee, 0) as fee,
      (coalesce(delivery.delivered_at, delivery.updated_at, delivery.created_at)
        at time zone 'America/Bogota')::date as delivered_on,
      delivery.settlement_status
    from public.deliveries delivery
    where delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id
      and delivery.status = 'entregado'
  )
  select
    coalesce(sum(completed.fee) filter (where completed.delivered_on = v_today), 0),
    coalesce(sum(completed.fee) filter (where completed.delivered_on >= v_month_start), 0),
    coalesce(sum(completed.fee) filter (where completed.settlement_status <> 'settled'), 0),
    coalesce(sum(completed.fee) filter (where completed.settlement_status = 'settled'), 0)
  from completed;
end;
$$;

create or replace function public.set_courier_delivery_settlement(
  p_store_slug text,
  p_delivery_id uuid,
  p_status text
)
returns table (delivery_id uuid, settlement_status text, settled_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;
  if p_status not in ('unsettled', 'pending_review', 'settled') then
    raise exception 'Estado de liquidación no válido';
  end if;

  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug));
  if v_store_id is null or not public.is_store_admin(v_store_id) then
    raise exception 'Solo el administrador de la tienda puede actualizar liquidaciones';
  end if;

  return query
  update public.deliveries delivery
  set settlement_status = p_status,
      settled_at = case when p_status = 'settled' then now() else null end,
      updated_at = now()
  where delivery.id = p_delivery_id
    and delivery.store_id = v_store_id
    and delivery.status = 'entregado'
  returning delivery.id, delivery.settlement_status, delivery.settled_at;

  if not found then
    raise exception 'No se encontró una entrega finalizada de esta tienda';
  end if;
end;
$$;

revoke all on function public.get_public_delivery_options(text) from public;
revoke all on function public.set_delivery_delivered_at() from public;
revoke all on function public.get_courier_profile(text) from public;
revoke all on function public.courier_stop_delivery_location(text, uuid) from public;
revoke all on function public.update_courier_profile(text, text, text, text) from public;
revoke all on function public.get_courier_dashboard_deliveries(text) from public;
revoke all on function public.get_courier_earnings_summary(text) from public;
revoke all on function public.set_courier_delivery_settlement(text, uuid, text) from public;
grant execute on function public.get_public_delivery_options(text) to anon, authenticated;
grant execute on function public.get_courier_profile(text) to authenticated;
grant execute on function public.courier_stop_delivery_location(text, uuid) to authenticated;
grant execute on function public.update_courier_profile(text, text, text, text) to authenticated;
grant execute on function public.get_courier_dashboard_deliveries(text) to authenticated;
grant execute on function public.get_courier_earnings_summary(text) to authenticated;
grant execute on function public.set_courier_delivery_settlement(text, uuid, text) to authenticated;

notify pgrst, 'reload schema';
