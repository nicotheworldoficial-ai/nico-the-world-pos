create table if not exists public.delivery_zones (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 100),
  reference_price numeric(14,2) not null default 0 check (reference_price >= 0),
  description text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, name),
  unique (store_id, id)
);

create table if not exists public.couriers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  name text not null check (char_length(trim(name)) between 1 and 100),
  phone text not null default '',
  vehicle text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (store_id, id)
);

create unique index if not exists couriers_store_user_uidx
  on public.couriers(store_id, user_id)
  where user_id is not null;

create table if not exists public.deliveries (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  tracking_code text not null unique,
  courier_id uuid,
  customer_name text not null default 'Cliente',
  customer_phone text not null default '',
  fulfillment_type text not null check (fulfillment_type in ('pickup', 'delivery')),
  payment_method text not null check (payment_method in ('transferencia', 'contra_entrega')),
  zone_id uuid,
  estimated_fee numeric(14,2) not null default 0 check (estimated_fee >= 0),
  final_fee numeric(14,2) check (final_fee is null or final_fee >= 0),
  order_total numeric(14,2) not null check (order_total >= 0),
  address text not null default '',
  customer_lat numeric(10,7),
  customer_lng numeric(10,7),
  courier_lat numeric(10,7),
  courier_lng numeric(10,7),
  courier_updated_at timestamptz,
  status text not null default 'pendiente'
    check (status in ('pendiente', 'asignado', 'en_camino', 'entregado', 'cancelado')),
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (store_id, courier_id)
    references public.couriers(store_id, id) on delete set null (courier_id),
  foreign key (store_id, zone_id)
    references public.delivery_zones(store_id, id) on delete set null (zone_id),
  check (customer_lat is null or customer_lat between -90 and 90),
  check (customer_lng is null or customer_lng between -180 and 180),
  check (courier_lat is null or courier_lat between -90 and 90),
  check (courier_lng is null or courier_lng between -180 and 180),
  check (
    (fulfillment_type = 'pickup' and zone_id is null and estimated_fee = 0)
    or fulfillment_type = 'delivery'
  )
);

create index if not exists delivery_zones_store_active_idx
  on public.delivery_zones(store_id, active, name);
create index if not exists couriers_store_active_idx
  on public.couriers(store_id, active, name);
create index if not exists deliveries_store_created_idx
  on public.deliveries(store_id, created_at desc);
create index if not exists deliveries_courier_status_idx
  on public.deliveries(courier_id, status, created_at desc);

alter table public.delivery_zones enable row level security;
alter table public.couriers enable row level security;
alter table public.deliveries enable row level security;

revoke all on table public.delivery_zones, public.couriers, public.deliveries from public, anon, authenticated;
grant select, insert, update, delete on public.delivery_zones, public.couriers to authenticated;
grant select on public.deliveries to authenticated;
grant update (courier_id, status, final_fee, notes, updated_at) on public.deliveries to authenticated;

drop policy if exists "delivery_zones_admin_all" on public.delivery_zones;
create policy "delivery_zones_admin_all"
on public.delivery_zones for all to authenticated
using ((select public.is_store_staff(store_id)))
with check ((select public.is_store_staff(store_id)));

drop policy if exists "delivery_zones_member_select" on public.delivery_zones;
drop policy if exists "delivery_zones_staff_select" on public.delivery_zones;
create policy "delivery_zones_staff_select"
on public.delivery_zones for select to authenticated
using ((select public.is_store_staff(store_id)));

drop policy if exists "couriers_member_select" on public.couriers;
drop policy if exists "couriers_staff_or_self_select" on public.couriers;
create policy "couriers_staff_or_self_select"
on public.couriers for select to authenticated
using (
  (select public.is_store_staff(store_id))
  or user_id = (select auth.uid())
);

drop policy if exists "couriers_admin_insert" on public.couriers;
create policy "couriers_admin_insert"
on public.couriers for insert to authenticated
with check ((select public.is_store_staff(store_id)));

drop policy if exists "couriers_admin_update" on public.couriers;
create policy "couriers_admin_update"
on public.couriers for update to authenticated
using ((select public.is_store_staff(store_id)))
with check ((select public.is_store_staff(store_id)));

drop policy if exists "couriers_admin_delete" on public.couriers;
create policy "couriers_admin_delete"
on public.couriers for delete to authenticated
using ((select public.is_store_staff(store_id)));

drop policy if exists "deliveries_admin_or_assigned_courier_select" on public.deliveries;
create policy "deliveries_admin_or_assigned_courier_select"
on public.deliveries for select to authenticated
using (
  (select public.is_store_staff(store_id))
  or exists (
    select 1
    from public.couriers courier
    where courier.id = deliveries.courier_id
      and courier.store_id = deliveries.store_id
      and courier.user_id = (select auth.uid())
      and courier.active
  )
);

drop policy if exists "deliveries_admin_update" on public.deliveries;
create policy "deliveries_admin_update"
on public.deliveries for update to authenticated
using ((select public.is_store_staff(store_id)))
with check ((select public.is_store_staff(store_id)));

insert into public.delivery_zones (store_id, name, reference_price, description, active)
select store.id, zones.name, zones.price, zones.description, true
from public.stores store
cross join (values
  ('Centro de Cali', 12000::numeric, 'Base de referencia: barrio Álamos, norte de Cali. Centro: promedio entre $11.500 y $12.000; confirmar con el domiciliario.'),
  ('Sur de Cali', 15000::numeric, 'Base de referencia: barrio Álamos, norte de Cali. Tarifa estimada sujeta a confirmación con el domiciliario.'),
  ('Municipios / sitios aledaños', 20000::numeric, 'Base de referencia: barrio Álamos, norte de Cali. Tarifa estimada sujeta a confirmación con el domiciliario.')
) as zones(name, price, description)
where store.slug = 'nico-the-world'
on conflict (store_id, name) do nothing;

create or replace function public.get_public_delivery_zones(p_store_slug text)
returns table (
  id uuid,
  name text,
  reference_price numeric,
  description text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select zone.id, zone.name, zone.reference_price, zone.description
  from public.delivery_zones zone
  join public.stores store on store.id = zone.store_id
  where store.slug = lower(trim(p_store_slug))
    and store.active = true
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
set search_path = public, pg_temp
as $$
declare
  v_store_id uuid;
  v_zone_name text;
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
    or p_customer_lat is not null and (p_customer_lat not between -90 and 90 or p_customer_lng not between -180 and 180) then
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
    select zone.reference_price, zone.name
    into v_fee, v_zone_name
    from public.delivery_zones zone
    where zone.id = p_zone_id
      and zone.store_id = v_store_id
      and zone.active;
    if not found then
      raise exception 'La zona de entrega ya no está disponible';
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
  select v_tracking_code, v_quote_number, v_total, v_fee, p_fulfillment_type, v_zone_name, p_payment_method,
    quote.quote_items, quote.notes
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
set search_path = public, pg_temp
as $$
  select
    delivery.status,
    delivery.fulfillment_type,
    zone.name,
    courier.name,
    delivery.courier_lat,
    delivery.courier_lng,
    delivery.courier_updated_at
  from public.deliveries delivery
  left join public.delivery_zones zone
    on zone.id = delivery.zone_id and zone.store_id = delivery.store_id
  left join public.couriers courier
    on courier.id = delivery.courier_id and courier.store_id = delivery.store_id
  where delivery.tracking_code = upper(trim(p_tracking_code))
  limit 1;
$$;

create or replace function public.get_courier_deliveries(p_store_slug text)
returns table (
  id uuid,
  tracking_code text,
  customer_name text,
  customer_phone text,
  fulfillment_type text,
  payment_method text,
  estimated_fee numeric,
  final_fee numeric,
  order_total numeric,
  address text,
  customer_lat numeric,
  customer_lng numeric,
  zone_name text,
  status text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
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
    delivery.order_total,
    delivery.address,
    delivery.customer_lat,
    delivery.customer_lng,
    zone.name,
    delivery.status,
    delivery.created_at
  from public.deliveries delivery
  join public.stores store on store.id = delivery.store_id
  join public.couriers courier
    on courier.id = delivery.courier_id
    and courier.store_id = delivery.store_id
    and courier.user_id = auth.uid()
    and courier.active
  left join public.delivery_zones zone
    on zone.id = delivery.zone_id and zone.store_id = delivery.store_id
  where store.slug = lower(trim(p_store_slug))
    and delivery.status in ('asignado', 'en_camino');
end;
$$;

create or replace function public.courier_update_delivery(
  p_store_slug text,
  p_delivery_id uuid,
  p_status text default null,
  p_lat numeric default null,
  p_lng numeric default null
)
returns table (id uuid, status text)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;
  if (p_lat is null) <> (p_lng is null)
    or p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180) then
    raise exception 'Ubicación GPS no válida';
  end if;

  select store.id, courier.id
  into v_store_id, v_courier_id
  from public.stores store
  join public.couriers courier on courier.store_id = store.id
  where store.slug = lower(trim(p_store_slug))
    and courier.user_id = auth.uid()
    and courier.active;
  if v_courier_id is null then
    raise exception 'No tienes un perfil de domiciliario activo para esta tienda';
  end if;

  if p_status is null then
    if p_lat is null then
      raise exception 'Se requiere una ubicación para actualizar el seguimiento';
    end if;
    return query
    update public.deliveries delivery
    set courier_lat = p_lat,
        courier_lng = p_lng,
        courier_updated_at = now(),
        updated_at = now()
    where delivery.id = p_delivery_id
      and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id
      and delivery.status = 'en_camino'
    returning delivery.id, delivery.status;
  elsif p_status = 'en_camino' then
    return query
    update public.deliveries delivery
    set status = 'en_camino',
        courier_lat = coalesce(p_lat, delivery.courier_lat),
        courier_lng = coalesce(p_lng, delivery.courier_lng),
        courier_updated_at = case when p_lat is null then delivery.courier_updated_at else now() end,
        updated_at = now()
    where delivery.id = p_delivery_id
      and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id
      and delivery.status in ('asignado', 'en_camino')
    returning delivery.id, delivery.status;
  elsif p_status = 'entregado' then
    return query
    update public.deliveries delivery
    set status = 'entregado', updated_at = now()
    where delivery.id = p_delivery_id
      and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id
      and delivery.status = 'en_camino'
    returning delivery.id, delivery.status;
  else
    raise exception 'Cambio de estado no permitido';
  end if;

  if not found then
    raise exception 'Entrega no asignada o transición de estado no válida';
  end if;
end;
$$;

revoke all on function public.get_public_delivery_zones(text) from public;
revoke all on function public.create_public_delivery(text, text, text, text, jsonb, text, text, uuid, text, numeric, numeric, text) from public;
revoke all on function public.get_delivery_tracking(text) from public;
revoke all on function public.get_courier_deliveries(text) from public;
revoke all on function public.courier_update_delivery(text, uuid, text, numeric, numeric) from public;
grant execute on function public.get_public_delivery_zones(text) to anon, authenticated;
grant execute on function public.create_public_delivery(text, text, text, text, jsonb, text, text, uuid, text, numeric, numeric, text) to anon, authenticated;
grant execute on function public.get_delivery_tracking(text) to anon, authenticated;
grant execute on function public.get_courier_deliveries(text) to authenticated;
grant execute on function public.courier_update_delivery(text, uuid, text, numeric, numeric) to authenticated;

notify pgrst, 'reload schema';
