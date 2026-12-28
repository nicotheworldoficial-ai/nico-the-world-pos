alter table public.deliveries
  add column if not exists pickup_arrived_at timestamptz;

create table if not exists public.courier_presence_locations (
  store_id uuid not null references public.stores(id) on delete cascade,
  courier_id uuid not null references public.couriers(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  latitude numeric(10,7) not null check (latitude between -90 and 90),
  longitude numeric(10,7) not null check (longitude between -180 and 180),
  updated_at timestamptz not null default now(),
  primary key (store_id, courier_id)
);

alter table public.courier_presence_locations enable row level security;
revoke all on public.courier_presence_locations from public, anon, authenticated, service_role;

create or replace function public.set_courier_presence_location(
  p_store_slug text,
  p_lat numeric,
  p_lng numeric,
  p_active boolean
)
returns table (active boolean, updated_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
  v_availability_status text;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;
  if p_active is null then
    raise exception 'Se requiere indicar si el GPS está activo';
  end if;
  if p_active and (
    p_lat is null or p_lng is null
    or p_lat not between -90 and 90
    or p_lng not between -180 and 180
  ) then
    raise exception 'Coordenadas GPS no válidas';
  end if;

  select store.id, courier.id, courier.availability_status
  into v_store_id, v_courier_id, v_availability_status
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

  if p_active then
    if v_availability_status not in ('disponible', 'en_ruta') then
      raise exception 'Activa el estado Disponible o En ruta para compartir tu ubicación';
    end if;

    insert into public.courier_presence_locations (
      store_id, courier_id, user_id, latitude, longitude, updated_at
    ) values (
      v_store_id, v_courier_id, auth.uid(), p_lat, p_lng, now()
    )
    on conflict (store_id, courier_id) do update
      set user_id = excluded.user_id,
          latitude = excluded.latitude,
          longitude = excluded.longitude,
          updated_at = excluded.updated_at;

    return query
    select true, presence.updated_at
    from public.courier_presence_locations presence
    where presence.store_id = v_store_id
      and presence.courier_id = v_courier_id
      and presence.user_id = auth.uid();
  else
    delete from public.courier_presence_locations presence
    where presence.store_id = v_store_id
      and presence.courier_id = v_courier_id
      and presence.user_id = auth.uid();
    return query select false, null::timestamptz;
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

  if p_availability_status = 'no_disponible' then
    delete from public.courier_presence_locations presence
    where presence.store_id = v_store_id
      and presence.courier_id = v_courier_id
      and presence.user_id = auth.uid();

    update public.deliveries delivery
    set courier_lat = null,
        courier_lng = null,
        courier_updated_at = null,
        updated_at = now()
    where delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id
      and delivery.status = 'en_camino';
  elsif p_availability_status = 'disponible' then
    update public.deliveries delivery
    set courier_lat = null,
        courier_lng = null,
        courier_updated_at = null,
        updated_at = now()
    where delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id
      and delivery.status = 'en_camino';
  end if;

  return query select v_phone, v_vehicle, p_availability_status;
end;
$$;

create or replace function public.get_courier_pickup_arrivals(p_store_slug text)
returns table (delivery_id uuid, pickup_arrived_at timestamptz)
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
  select delivery.id, delivery.pickup_arrived_at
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
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now())
    and delivery.status = 'asignado'
    and delivery.pickup_arrived_at is not null;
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
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
  v_availability_status text;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;
  if (p_lat is null) <> (p_lng is null)
    or p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180) then
    raise exception 'Ubicación GPS no válida';
  end if;

  select store.id, courier.id, courier.availability_status
  into v_store_id, v_courier_id, v_availability_status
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

  if p_status is null then
    if p_lat is null then
      raise exception 'Se requiere una ubicación para actualizar el seguimiento';
    end if;
    if v_availability_status <> 'en_ruta' then
      raise exception 'El seguimiento del pedido requiere el estado En ruta';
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
  elsif p_status = 'recogida' then
    if v_availability_status <> 'en_ruta' then
      raise exception 'Cambia tu estado a En ruta antes de iniciar la entrega';
    end if;
    return query
    update public.deliveries delivery
    set pickup_arrived_at = coalesce(delivery.pickup_arrived_at, now()),
        updated_at = now()
    where delivery.id = p_delivery_id
      and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id
      and delivery.status = 'asignado'
    returning delivery.id, delivery.status;
  elsif p_status = 'en_camino' then
    if v_availability_status <> 'en_ruta' then
      raise exception 'Cambia tu estado a En ruta antes de salir hacia el cliente';
    end if;
    return query
    update public.deliveries delivery
    set status = 'en_camino',
        courier_lat = p_lat,
        courier_lng = p_lng,
        courier_updated_at = case when p_lat is null then null else now() end,
        updated_at = now()
    where delivery.id = p_delivery_id
      and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id
      and delivery.status = 'asignado'
      and delivery.pickup_arrived_at is not null
    returning delivery.id, delivery.status;
  elsif p_status = 'entregado' then
    return query
    update public.deliveries delivery
    set status = 'entregado',
        updated_at = now()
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

revoke all on function public.set_courier_presence_location(text, numeric, numeric, boolean) from public;
revoke all on function public.update_courier_profile(text, text, text, text) from public;
revoke all on function public.get_courier_pickup_arrivals(text) from public;
revoke all on function public.courier_update_delivery(text, uuid, text, numeric, numeric) from public;
grant execute on function public.set_courier_presence_location(text, numeric, numeric, boolean) to authenticated;
grant execute on function public.update_courier_profile(text, text, text, text) to authenticated;
grant execute on function public.get_courier_pickup_arrivals(text) to authenticated;
grant execute on function public.courier_update_delivery(text, uuid, text, numeric, numeric) to authenticated;

notify pgrst, 'reload schema';
