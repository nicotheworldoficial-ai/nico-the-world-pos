create or replace function public.guard_sale_cash_session()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_status text;
begin
  if new.cash_session_id is null then
    raise exception 'Abre la caja antes de registrar una venta';
  end if;

  select cash.status
  into v_status
  from public.cash_sessions cash
  where cash.id = new.cash_session_id
    and cash.store_id = new.store_id
  for update;

  if not found or v_status <> 'open' then
    raise exception 'Sesión de caja inválida o cerrada';
  end if;
  return new;
end;
$$;

create or replace function public.open_store_cash_session(p_store_id uuid, p_opening_cash numeric default 0)
returns public.cash_sessions
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_session public.cash_sessions;
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'No tienes permiso para abrir caja en esta tienda';
  end if;
  if p_opening_cash is null or p_opening_cash < 0 then
    raise exception 'La base de apertura debe ser cero o mayor';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_store_id::text, 0));
  select * into v_session
  from public.cash_sessions
  where store_id = p_store_id and status = 'open'
  order by opened_at desc
  limit 1
  for update;
  if v_session.id is not null then return v_session; end if;
  insert into public.cash_sessions(store_id, opened_by, opening_cash, status)
  values (p_store_id, auth.uid(), p_opening_cash, 'open')
  returning * into v_session;
  return v_session;
end;
$$;

revoke insert on table public.cash_sessions from public, anon, authenticated;
revoke all on function public.open_store_cash_session(uuid,numeric) from public, anon;
grant execute on function public.open_store_cash_session(uuid,numeric) to authenticated;

create table if not exists public.courier_shift_sessions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  courier_id uuid not null references public.couriers(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  ended_at timestamptz,
  close_reason text not null default '',
  foreign key (store_id, courier_id)
    references public.couriers(store_id, id) on delete cascade
);

create unique index if not exists courier_shift_sessions_one_open_idx
  on public.courier_shift_sessions(store_id, courier_id)
  where ended_at is null;
create index if not exists courier_shift_sessions_user_open_idx
  on public.courier_shift_sessions(user_id, store_id, last_seen_at desc)
  where ended_at is null;

alter table public.courier_shift_sessions enable row level security;
revoke all on table public.courier_shift_sessions from public, anon, authenticated, service_role;

update public.couriers courier
set availability_status = 'no_disponible'
where courier.availability_status in ('disponible', 'en_ruta')
  and not exists (
    select 1 from public.courier_shift_sessions shift
    where shift.store_id = courier.store_id and shift.courier_id = courier.id
      and shift.ended_at is null
      and shift.last_seen_at >= now() - interval '15 minutes'
  );

create or replace function public.guard_courier_availability_write()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' then
      new.availability_status := 'no_disponible';
    elsif new.availability_status is distinct from old.availability_status
       and coalesce(current_setting('ntw.courier_shift_rpc', true), '') <> '1' then
      raise exception 'La disponibilidad solo puede cambiarse desde el flujo seguro de turnos';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists couriers_guard_availability_write on public.couriers;
drop trigger if exists couriers_guard_availability_insert on public.couriers;
create trigger couriers_guard_availability_insert
before insert on public.couriers
for each row execute function public.guard_courier_availability_write();
create trigger couriers_guard_availability_write
before update of availability_status on public.couriers
for each row execute function public.guard_courier_availability_write();

create or replace function public.guard_courier_delivery_shift()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_is_assigned_courier boolean;
begin
  if auth.uid() is null or new.courier_id is null then return new; end if;
  select exists (
    select 1
    from public.couriers courier
    join public.courier_accounts account
      on account.store_id = courier.store_id and account.courier_id = courier.id
    where courier.store_id = new.store_id and courier.id = new.courier_id
      and courier.user_id = auth.uid() and account.user_id = auth.uid()
      and account.status = 'active' and courier.active
  ) into v_is_assigned_courier;
  if not v_is_assigned_courier then return new; end if;

  if old.status is not distinct from new.status
     and old.courier_accepted_at is not distinct from new.courier_accepted_at
     and old.pickup_arrived_at is not distinct from new.pickup_arrived_at
     and old.product_picked_up_at is not distinct from new.product_picked_up_at
     and new.courier_lat is null and new.courier_lng is null
     and new.courier_updated_at is null then
    return new;
  end if;

  update public.courier_shift_sessions
  set last_seen_at = now()
  where store_id = new.store_id and courier_id = new.courier_id
    and user_id = auth.uid() and ended_at is null
    and last_seen_at >= now() - interval '15 minutes';
  if not found then
    raise exception 'Abre un turno activo en Disponible antes de actualizar la entrega';
  end if;
  return new;
end;
$$;

drop trigger if exists deliveries_guard_courier_shift on public.deliveries;
create trigger deliveries_guard_courier_shift
before update on public.deliveries
for each row execute function public.guard_courier_delivery_shift();

alter table public.store_pickup_points
  add column if not exists neighborhood text not null default '';

drop function if exists public.get_store_pickup_points(text);
create function public.get_store_pickup_points(p_store_slug text)
returns table (
  id uuid, label text, neighborhood text, address text, latitude numeric, longitude numeric,
  contact_phone text, is_default boolean, active boolean, created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid;
begin
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and public.is_store_admin(store.id);
  if v_store_id is null then
    raise exception 'No tienes permiso para administrar los puntos de recogida de esta tienda';
  end if;
  return query
  select point.id, point.label, point.neighborhood, point.address, point.latitude, point.longitude,
         point.contact_phone, point.is_default, point.active, point.created_at
  from public.store_pickup_points point
  where point.store_id = v_store_id
  order by point.is_default desc, point.label;
end;
$$;

drop function if exists public.get_public_pickup_points(text);
create function public.get_public_pickup_points(p_store_slug text)
returns table (
  id uuid, label text, neighborhood text, address text, latitude numeric, longitude numeric, contact_phone text
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select point.id, point.label, point.neighborhood, point.address,
         point.latitude, point.longitude, point.contact_phone
  from public.store_pickup_points point
  join public.stores store on store.id = point.store_id
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now())
    and point.active
  order by point.is_default desc, point.label;
$$;

drop function if exists public.upsert_store_pickup_point(text,uuid,text,text,numeric,numeric,text,boolean,boolean);
create function public.upsert_store_pickup_point(
  p_store_slug text,
  p_id uuid,
  p_label text,
  p_neighborhood text,
  p_address text,
  p_latitude numeric,
  p_longitude numeric,
  p_contact_phone text,
  p_is_default boolean,
  p_active boolean
)
returns table (
  id uuid, label text, neighborhood text, address text, latitude numeric, longitude numeric,
  contact_phone text, is_default boolean, active boolean
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_id uuid;
  v_label text := left(trim(coalesce(p_label, '')), 100);
  v_phone text := regexp_replace(coalesce(p_contact_phone, ''), '[^0-9]', '', 'g');
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if v_label = '' then raise exception 'El nombre del punto de recogida es obligatorio'; end if;
  if (p_latitude is null) <> (p_longitude is null)
     or p_latitude is not null and (p_latitude not between -90 and 90 or p_longitude not between -180 and 180) then
    raise exception 'Las coordenadas del punto de recogida no son válidas';
  end if;
  if v_phone <> '' and char_length(v_phone) not between 7 and 20 then
    raise exception 'El teléfono debe tener entre 7 y 20 dígitos';
  end if;
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and public.is_store_admin(store.id)
  for update;
  if v_store_id is null then raise exception 'No tienes permiso para administrar esta tienda'; end if;
  if p_id is not null and not exists (
    select 1 from public.store_pickup_points point
    where point.id = p_id and point.store_id = v_store_id
  ) then raise exception 'El punto de recogida no pertenece a esta tienda'; end if;
  if coalesce(p_is_default, false) and coalesce(p_active, true) then
    update public.store_pickup_points
    set is_default = false, updated_at = now()
    where store_id = v_store_id and is_default and id is distinct from p_id;
  end if;
  insert into public.store_pickup_points (
    id, store_id, label, neighborhood, address, latitude, longitude, contact_phone,
    is_default, active, updated_at
  ) values (
    coalesce(p_id, gen_random_uuid()), v_store_id, v_label,
    left(trim(coalesce(p_neighborhood, '')), 100),
    left(trim(coalesce(p_address, '')), 300), p_latitude, p_longitude,
    v_phone, coalesce(p_is_default, false) and coalesce(p_active, true),
    coalesce(p_active, true), now()
  )
  on conflict (id) do update
    set label = excluded.label,
        neighborhood = excluded.neighborhood,
        address = excluded.address,
        latitude = excluded.latitude,
        longitude = excluded.longitude,
        contact_phone = excluded.contact_phone,
        is_default = excluded.is_default,
        active = excluded.active,
        updated_at = excluded.updated_at
  returning store_pickup_points.id into v_id;
  return query
  select point.id, point.label, point.neighborhood, point.address,
         point.latitude, point.longitude, point.contact_phone, point.is_default, point.active
  from public.store_pickup_points point
  where point.id = v_id and point.store_id = v_store_id;
end;
$$;

revoke all on function public.get_store_pickup_points(text) from public, anon;
revoke all on function public.get_public_pickup_points(text) from public;
revoke all on function public.upsert_store_pickup_point(text,uuid,text,text,text,numeric,numeric,text,boolean,boolean) from public, anon;
grant execute on function public.get_store_pickup_points(text) to authenticated;
grant execute on function public.get_public_pickup_points(text) to anon, authenticated;
grant execute on function public.upsert_store_pickup_point(text,uuid,text,text,text,numeric,numeric,text,boolean,boolean) to authenticated;

create or replace function public.update_courier_profile(
  p_store_slug text,
  p_contact_phone text,
  p_vehicle text,
  p_availability_status text
)
returns table (contact_phone text, vehicle text, availability_status text)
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
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_availability_status not in ('disponible', 'en_ruta', 'no_disponible') then
    raise exception 'Estado de disponibilidad no válido';
  end if;
  if v_phone <> '' and char_length(v_phone) not between 7 and 20 then
    raise exception 'El WhatsApp debe tener entre 7 y 20 dígitos';
  end if;
  select store.id, courier.id into v_store_id, v_courier_id
  from public.stores store
  join public.courier_accounts account
    on account.store_id = store.id and account.user_id = auth.uid() and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id and courier.id = account.courier_id
       and courier.user_id = auth.uid() and courier.active
  where store.slug = lower(trim(p_store_slug))
    and store.active and (store.active_until is null or store.active_until >= now())
  for update of courier;
  if v_courier_id is null then raise exception 'No tienes un perfil de domiciliario activo para esta tienda'; end if;

  update public.courier_shift_sessions
  set ended_at = now(), close_reason = 'turno expirado'
  where store_id = v_store_id and courier_id = v_courier_id
    and ended_at is null and last_seen_at < now() - interval '15 minutes';

  if p_availability_status = 'disponible' then
    insert into public.courier_shift_sessions(store_id, courier_id, user_id)
    select v_store_id, v_courier_id, auth.uid()
    where not exists (
      select 1 from public.courier_shift_sessions shift
      where shift.store_id = v_store_id and shift.courier_id = v_courier_id
        and shift.ended_at is null and shift.last_seen_at >= now() - interval '15 minutes'
    );
    update public.courier_shift_sessions
    set last_seen_at = now()
    where store_id = v_store_id and courier_id = v_courier_id
      and user_id = auth.uid() and ended_at is null;
  elsif p_availability_status = 'en_ruta' and not exists (
    select 1 from public.courier_shift_sessions shift
    where shift.store_id = v_store_id and shift.courier_id = v_courier_id
      and shift.user_id = auth.uid() and shift.ended_at is null
      and shift.last_seen_at >= now() - interval '15 minutes'
  ) then
    raise exception 'Inicia el turno en Disponible antes de cambiar a En ruta';
  elsif p_availability_status = 'no_disponible' then
    update public.courier_shift_sessions
    set ended_at = now(), close_reason = 'pausa o cierre solicitado'
    where store_id = v_store_id and courier_id = v_courier_id
      and user_id = auth.uid() and ended_at is null;
  end if;

  update public.courier_accounts
  set contact_phone = nullif(v_phone, ''), updated_at = now()
  where store_id = v_store_id and courier_id = v_courier_id
    and user_id = auth.uid() and status = 'active';
  perform set_config('ntw.courier_shift_rpc', '1', true);
  update public.couriers
  set phone = v_phone, vehicle = v_vehicle, availability_status = p_availability_status
  where store_id = v_store_id and id = v_courier_id
    and user_id = auth.uid() and active;

  if p_availability_status = 'no_disponible' then
    delete from public.courier_presence_locations
    where store_id = v_store_id and courier_id = v_courier_id and user_id = auth.uid();
    update public.deliveries
    set courier_lat = null, courier_lng = null, courier_updated_at = null, updated_at = now()
    where store_id = v_store_id and courier_id = v_courier_id and status = 'en_camino';
  elsif p_availability_status = 'disponible' then
    update public.deliveries
    set courier_lat = null, courier_lng = null, courier_updated_at = null, updated_at = now()
    where store_id = v_store_id and courier_id = v_courier_id and status = 'en_camino';
  end if;
  return query select v_phone, v_vehicle, p_availability_status;
end;
$$;

create or replace function public.touch_courier_shift(p_store_slug text)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid; v_courier_id uuid; v_shift_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select store.id, courier.id into v_store_id, v_courier_id
  from public.stores store
  join public.courier_accounts account
    on account.store_id = store.id and account.user_id = auth.uid() and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id and courier.id = account.courier_id
       and courier.user_id = auth.uid() and courier.active
  where store.slug = lower(trim(p_store_slug)) and store.active
    and (store.active_until is null or store.active_until >= now())
  for update of courier;
  if v_courier_id is null then raise exception 'No tienes un perfil de domiciliario activo para esta tienda'; end if;
  select shift.id into v_shift_id
  from public.courier_shift_sessions shift
  where shift.store_id = v_store_id and shift.courier_id = v_courier_id
    and shift.user_id = auth.uid() and shift.ended_at is null
  for update;
  if v_shift_id is null then
    perform set_config('ntw.courier_shift_rpc', '1', true);
    update public.couriers set availability_status = 'no_disponible'
    where store_id = v_store_id and id = v_courier_id
      and user_id = auth.uid() and availability_status <> 'no_disponible';
    delete from public.courier_presence_locations
    where store_id = v_store_id and courier_id = v_courier_id and user_id = auth.uid();
    update public.deliveries
    set courier_lat = null, courier_lng = null, courier_updated_at = null, updated_at = now()
    where store_id = v_store_id and courier_id = v_courier_id and status = 'en_camino';
    return false;
  end if;
  update public.courier_shift_sessions
  set ended_at = now(), close_reason = 'turno expirado'
  where id = v_shift_id and last_seen_at < now() - interval '15 minutes';
  if not found then
    update public.courier_shift_sessions set last_seen_at = now() where id = v_shift_id;
    return true;
  end if;
  perform set_config('ntw.courier_shift_rpc', '1', true);
  update public.couriers set availability_status = 'no_disponible'
  where store_id = v_store_id and id = v_courier_id and user_id = auth.uid();
  delete from public.courier_presence_locations
  where store_id = v_store_id and courier_id = v_courier_id and user_id = auth.uid();
  update public.deliveries
  set courier_lat = null, courier_lng = null, courier_updated_at = null, updated_at = now()
  where store_id = v_store_id and courier_id = v_courier_id and status = 'en_camino';
  return false;
end;
$$;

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
declare v_store_id uuid; v_courier_id uuid; v_status text;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_active is null then raise exception 'Se requiere indicar si el GPS está activo'; end if;
  if p_active and (p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180) then
    raise exception 'Coordenadas GPS no válidas';
  end if;
  select store.id, courier.id, courier.availability_status
  into v_store_id, v_courier_id, v_status
  from public.stores store
  join public.courier_accounts account
    on account.store_id = store.id and account.user_id = auth.uid() and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id and courier.id = account.courier_id
       and courier.user_id = auth.uid() and courier.active
  where store.slug = lower(trim(p_store_slug)) and store.active
    and (store.active_until is null or store.active_until >= now());
  if v_courier_id is null then raise exception 'No tienes un perfil de domiciliario activo para esta tienda'; end if;
  if p_active then
    if v_status not in ('disponible', 'en_ruta') then
      raise exception 'Inicia un turno disponible antes de compartir ubicación';
    end if;
    update public.courier_shift_sessions
    set last_seen_at = now()
    where store_id = v_store_id and courier_id = v_courier_id
      and user_id = auth.uid() and ended_at is null
      and last_seen_at >= now() - interval '15 minutes';
    if not found then raise exception 'No hay un turno abierto. Activa Disponible para iniciar uno'; end if;
    insert into public.courier_presence_locations(store_id, courier_id, user_id, latitude, longitude, updated_at)
    values (v_store_id, v_courier_id, auth.uid(), p_lat, p_lng, now())
    on conflict (store_id, courier_id) do update
      set user_id = excluded.user_id, latitude = excluded.latitude,
          longitude = excluded.longitude, updated_at = now();
    return query select true, presence.updated_at
    from public.courier_presence_locations presence
    where presence.store_id = v_store_id and presence.courier_id = v_courier_id
      and presence.user_id = auth.uid();
  else
    delete from public.courier_presence_locations
    where store_id = v_store_id and courier_id = v_courier_id and user_id = auth.uid();
    return query select false, null::timestamptz;
  end if;
end;
$$;

revoke all on function public.touch_courier_shift(text) from public, anon;
grant execute on function public.touch_courier_shift(text) to authenticated;
revoke all on function public.update_courier_profile(text,text,text,text) from public, anon;
grant execute on function public.update_courier_profile(text,text,text,text) to authenticated;
revoke all on function public.set_courier_presence_location(text,numeric,numeric,boolean) from public, anon;
grant execute on function public.set_courier_presence_location(text,numeric,numeric,boolean) to authenticated;

drop policy if exists store_expenses_select_member on public.store_expenses;
drop policy if exists store_expenses_select_admin on public.store_expenses;
create policy store_expenses_select_admin
  on public.store_expenses for select to authenticated
  using ((select public.is_store_admin(store_id)));

create or replace function public.save_store_expense(
  p_store_slug text,
  p_id uuid default null,
  p_category text default 'otros',
  p_amount numeric default 0,
  p_expense_date date default current_date,
  p_payment_method text default 'Efectivo',
  p_vendor text default '',
  p_note text default ''
)
returns public.store_expenses
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid; v_row public.store_expenses;
begin
  select id into v_store_id from public.stores
  where slug = lower(trim(p_store_slug)) limit 1;
  if v_store_id is null or not public.is_store_admin(v_store_id) then
    raise exception 'Solo propietarios o administradores pueden gestionar gastos';
  end if;
  if p_category not in ('mercancia', 'arriendo', 'domicilios', 'servicios', 'otros')
     or p_amount is null or p_amount < 0
     or p_payment_method not in ('Efectivo', 'Nequi', 'Bancolombia', 'Transferencia') then
    raise exception 'Datos de gasto no válidos';
  end if;
  if p_id is null then
    insert into public.store_expenses(
      store_id, category, amount, expense_date, payment_method, vendor, note, created_by
    ) values (
      v_store_id, p_category, p_amount, coalesce(p_expense_date, current_date),
      p_payment_method, left(trim(coalesce(p_vendor,'')), 120),
      left(trim(coalesce(p_note,'')), 2000), auth.uid()
    ) returning * into v_row;
  else
    update public.store_expenses
    set category = p_category, amount = p_amount,
        expense_date = coalesce(p_expense_date, current_date),
        payment_method = p_payment_method,
        vendor = left(trim(coalesce(p_vendor,'')), 120),
        note = left(trim(coalesce(p_note,'')), 2000), updated_at = now()
    where id = p_id and store_id = v_store_id
    returning * into v_row;
    if v_row.id is null then raise exception 'Gasto no encontrado'; end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.update_store_team_member(
  p_store_slug text,
  p_user_id uuid,
  p_role text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_actor_role public.store_role;
  v_target_role public.store_role;
  v_owner_count integer;
begin
  select id into v_store_id from public.stores
  where slug = lower(trim(p_store_slug)) limit 1;
  if v_store_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_store_id::text || ':team-owners', 0));
  end if;
  select role into v_actor_role from public.store_members
  where store_id = v_store_id and user_id = auth.uid();
  if v_store_id is null or coalesce(v_actor_role::text, '') not in ('owner', 'admin') then
    raise exception 'Solo propietarios o administradores pueden gestionar el equipo';
  end if;
  if p_role not in ('owner', 'admin', 'staff') then raise exception 'Rol no válido'; end if;
  if p_role = 'owner' and v_actor_role <> 'owner' then
    raise exception 'Solo un propietario puede asignar el rol de propietario';
  end if;
  select role into v_target_role from public.store_members
  where store_id = v_store_id and user_id = p_user_id
  for update;
  if v_target_role is null then raise exception 'Miembro no encontrado'; end if;
  if v_target_role = 'owner' and v_actor_role <> 'owner' then
    raise exception 'Solo un propietario puede cambiar el rol de otro propietario';
  end if;
  if v_target_role = 'owner' and p_role <> 'owner' then
    select count(*) into v_owner_count from public.store_members
    where store_id = v_store_id and role = 'owner';
    if v_owner_count <= 1 then raise exception 'La tienda debe conservar al menos un propietario'; end if;
  end if;
  if p_user_id = auth.uid() and p_role <> 'owner' then
    raise exception 'No puedes quitar tu propio rol de propietario';
  end if;
  update public.store_members set role = p_role::public.store_role
  where store_id = v_store_id and user_id = p_user_id;
  return found;
end;
$$;

create or replace function public.remove_store_team_member(p_store_slug text, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_actor_role public.store_role;
  v_target_role public.store_role;
  v_owner_count integer;
begin
  select id into v_store_id from public.stores
  where slug = lower(trim(p_store_slug)) limit 1;
  if v_store_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_store_id::text || ':team-owners', 0));
  end if;
  select role into v_actor_role from public.store_members
  where store_id = v_store_id and user_id = auth.uid();
  if v_store_id is null or coalesce(v_actor_role::text, '') not in ('owner', 'admin') then
    raise exception 'Solo propietarios o administradores pueden retirar miembros';
  end if;
  if p_user_id = auth.uid() then raise exception 'No puedes retirarte a ti mismo'; end if;
  select role into v_target_role from public.store_members
  where store_id = v_store_id and user_id = p_user_id
  for update;
  if v_target_role is null then return false; end if;
  if v_target_role = 'owner' then
    if v_actor_role <> 'owner' then
      raise exception 'Solo un propietario puede retirar a otro propietario';
    end if;
    select count(*) into v_owner_count from public.store_members
    where store_id = v_store_id and role = 'owner';
    if v_owner_count <= 1 then raise exception 'La tienda debe conservar al menos un propietario'; end if;
  end if;
  delete from public.store_members where store_id = v_store_id and user_id = p_user_id;
  return found;
end;
$$;

revoke all on function public.save_store_expense(text,uuid,text,numeric,date,text,text,text) from public, anon, authenticated;
grant execute on function public.save_store_expense(text,uuid,text,numeric,date,text,text,text) to authenticated;
revoke all on function public.update_store_team_member(text,uuid,text) from public, anon, authenticated;
revoke all on function public.remove_store_team_member(text,uuid) from public, anon, authenticated;
grant execute on function public.update_store_team_member(text,uuid,text) to authenticated;
grant execute on function public.remove_store_team_member(text,uuid) to authenticated;

notify pgrst, 'reload schema';
