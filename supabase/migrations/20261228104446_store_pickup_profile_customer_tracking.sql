alter table public.stores
  add column if not exists business_description text not null default '',
  add column if not exists business_address text not null default '';

create table if not exists public.store_pickup_points (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  label text not null check (char_length(trim(label)) between 1 and 100),
  address text not null default '',
  latitude numeric(10,7) check (latitude is null or latitude between -90 and 90),
  longitude numeric(10,7) check (longitude is null or longitude between -180 and 180),
  contact_phone text not null default '',
  is_default boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, id),
  check ((latitude is null) = (longitude is null))
);

create unique index if not exists store_pickup_points_one_default_idx
  on public.store_pickup_points(store_id)
  where is_default and active;
create index if not exists store_pickup_points_public_idx
  on public.store_pickup_points(store_id, active, is_default);

alter table public.store_pickup_points enable row level security;
revoke all on public.store_pickup_points from public, anon, authenticated;

create or replace function public.is_publicly_active_store(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1
    from public.stores store
    where store.id = p_store_id
      and store.active
      and (store.active_until is null or store.active_until >= now())
  );
$$;

revoke all on function public.is_publicly_active_store(uuid) from public;
grant execute on function public.is_publicly_active_store(uuid) to anon, authenticated;
grant select (id, store_id, label, address, latitude, longitude, contact_phone, is_default)
  on public.store_pickup_points to anon, authenticated;
drop policy if exists store_pickup_points_public_active_read on public.store_pickup_points;
create policy store_pickup_points_public_active_read
  on public.store_pickup_points
  for select to anon, authenticated
  using (active and public.is_publicly_active_store(store_id));

alter table public.deliveries
  add column if not exists pickup_point_id uuid,
  add column if not exists customer_user_id uuid references auth.users(id) on delete set null,
  add column if not exists customer_location_mode text not null default 'manual',
  add column if not exists customer_reference text not null default '',
  add column if not exists payment_status text not null default 'pending',
  add column if not exists courier_accepted_at timestamptz,
  add column if not exists product_picked_up_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'deliveries_store_pickup_point_fk'
      and conrelid = 'public.deliveries'::regclass
  ) then
    alter table public.deliveries
      add constraint deliveries_store_pickup_point_fk
      foreign key (store_id, pickup_point_id)
      references public.store_pickup_points(store_id, id);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'deliveries_customer_location_mode_check'
      and conrelid = 'public.deliveries'::regclass
  ) then
    alter table public.deliveries
      add constraint deliveries_customer_location_mode_check
      check (customer_location_mode in ('pickup', 'current', 'live', 'manual'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'deliveries_payment_status_check'
      and conrelid = 'public.deliveries'::regclass
  ) then
    alter table public.deliveries
      add constraint deliveries_payment_status_check
      check (payment_status in ('pending', 'paid', 'cash_on_delivery'));
  end if;
end;
$$;

update public.deliveries
set payment_status = case
  when payment_method = 'contra_entrega' then 'cash_on_delivery'
  else 'pending'
end
where payment_status = 'pending';

create index if not exists deliveries_customer_orders_idx
  on public.deliveries(customer_user_id, store_id, created_at desc);

create table if not exists public.delivery_customer_locations (
  delivery_id uuid primary key references public.deliveries(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  customer_user_id uuid not null references auth.users(id) on delete cascade,
  latitude numeric(10,7) not null check (latitude between -90 and 90),
  longitude numeric(10,7) not null check (longitude between -180 and 180),
  updated_at timestamptz not null default now()
);

alter table public.delivery_customer_locations enable row level security;
revoke all on public.delivery_customer_locations from public, anon, authenticated, service_role;

create table if not exists public.delivery_status_events (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  status text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role text not null default 'system'
    check (actor_role in ('owner', 'admin', 'staff', 'courier', 'customer', 'system')),
  note text not null default '',
  notification_status text not null default 'not_applicable',
  created_at timestamptz not null default now()
);

alter table public.delivery_status_events
  add column if not exists status text;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'delivery_status_events'
      and column_name = 'event_type'
  ) then
    update public.delivery_status_events
    set status = event_type
    where status is null;
    alter table public.delivery_status_events drop column event_type;
  end if;
  alter table public.delivery_status_events alter column status set not null;
end;
$$;

alter table public.delivery_status_events
  add column if not exists actor_user_id uuid references auth.users(id) on delete set null,
  add column if not exists actor_role text not null default 'system',
  add column if not exists note text not null default '',
  add column if not exists notification_status text not null default 'not_applicable';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'delivery_status_events_actor_role_check'
      and conrelid = 'public.delivery_status_events'::regclass
  ) then
    alter table public.delivery_status_events
      add constraint delivery_status_events_actor_role_check
      check (actor_role in ('owner', 'admin', 'staff', 'courier', 'customer', 'system'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'delivery_status_events_notification_status_check'
      and conrelid = 'public.delivery_status_events'::regclass
  ) then
    alter table public.delivery_status_events
      add constraint delivery_status_events_notification_status_check
      check (notification_status in ('not_applicable', 'manual_pending', 'sent', 'failed'));
  end if;
end;
$$;

alter table public.delivery_status_events enable row level security;
revoke all on public.delivery_status_events from public, anon, authenticated, service_role;
grant select on public.delivery_status_events to authenticated;
create index if not exists delivery_status_events_delivery_idx
  on public.delivery_status_events(delivery_id, created_at);

alter table public.deliveries
  drop constraint if exists deliveries_status_check;
alter table public.deliveries
  add constraint deliveries_status_check
  check (status in ('pendiente', 'asignado', 'en_camino', 'entregado', 'cancelado'));

create or replace function public.record_delivery_status_event()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_actor_role text;
begin
  select member.role into v_actor_role
  from public.store_members member
  where member.store_id = new.store_id and member.user_id = auth.uid()
  limit 1;
  if coalesce(v_actor_role, '') not in ('owner', 'admin', 'staff') then
    if exists (
      select 1 from public.courier_accounts account
      where account.store_id = new.store_id
        and account.user_id = auth.uid()
        and account.status = 'active'
    ) then
      v_actor_role := 'courier';
    elsif new.customer_user_id = auth.uid() then
      v_actor_role := 'customer';
    else
      v_actor_role := 'system';
    end if;
  end if;

  if tg_op = 'INSERT' then
    insert into public.delivery_status_events (
      store_id, delivery_id, status, actor_user_id, actor_role, note
    ) values (
      new.store_id, new.id, new.status, auth.uid(), v_actor_role, 'Pedido recibido'
    );
    return new;
  end if;

  if old.courier_accepted_at is null and new.courier_accepted_at is not null then
    insert into public.delivery_status_events (
      store_id, delivery_id, status, actor_user_id, actor_role, note
    ) values (
      new.store_id, new.id, 'aceptado', auth.uid(), v_actor_role, 'Pedido aceptado por el domiciliario'
    );
  end if;
  if old.pickup_arrived_at is null and new.pickup_arrived_at is not null then
    insert into public.delivery_status_events (
      store_id, delivery_id, status, actor_user_id, actor_role, note
    ) values (
      new.store_id, new.id, 'recogida', auth.uid(), v_actor_role, 'Llegada al punto de recogida'
    );
  end if;
  if old.product_picked_up_at is null and new.product_picked_up_at is not null then
    insert into public.delivery_status_events (
      store_id, delivery_id, status, actor_user_id, actor_role, note, notification_status
    ) values (
      new.store_id, new.id, 'producto_recogido', auth.uid(), v_actor_role,
      'Producto recogido; aviso manual pendiente', 'manual_pending'
    );
  end if;
  if old.status is distinct from new.status then
    insert into public.delivery_status_events (
      store_id, delivery_id, status, actor_user_id, actor_role, note, notification_status
    ) values (
      new.store_id,
      new.id,
      new.status,
      auth.uid(),
      v_actor_role,
      'Estado del pedido actualizado',
      case when new.status = 'en_camino' then 'manual_pending' else 'not_applicable' end
    );
  end if;
  return new;
end;
$$;

create or replace function public.clear_finished_delivery_locations()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if new.status in ('entregado', 'cancelado') then
    new.courier_lat := null;
    new.courier_lng := null;
    new.courier_updated_at := null;
    new.customer_lat := null;
    new.customer_lng := null;
    new.customer_location_mode := 'manual';
  end if;
  return new;
end;
$$;

drop trigger if exists deliveries_clear_finished_locations on public.deliveries;
create trigger deliveries_clear_finished_locations
before update of status on public.deliveries
for each row execute function public.clear_finished_delivery_locations();

drop trigger if exists deliveries_record_status_event on public.deliveries;
create trigger deliveries_record_status_event
after insert or update of status, pickup_arrived_at, courier_accepted_at, product_picked_up_at on public.deliveries
for each row execute function public.record_delivery_status_event();

create or replace function public.remove_finished_customer_location()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if new.status in ('entregado', 'cancelado') and old.status is distinct from new.status then
    delete from public.delivery_customer_locations
    where delivery_id = new.id
      and store_id = new.store_id;
  end if;
  return new;
end;
$$;

drop trigger if exists deliveries_remove_finished_customer_location on public.deliveries;
create trigger deliveries_remove_finished_customer_location
after update of status on public.deliveries
for each row execute function public.remove_finished_customer_location();

create or replace function public.get_store_pickup_points(p_store_slug text)
returns table (
  id uuid, label text, address text, latitude numeric, longitude numeric,
  contact_phone text, is_default boolean, active boolean, created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
begin
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and public.is_store_admin(store.id);
  if v_store_id is null then
    raise exception 'No tienes permiso para administrar los puntos de recogida de esta tienda';
  end if;
  return query
  select point.id, point.label, point.address, point.latitude, point.longitude,
         point.contact_phone, point.is_default, point.active, point.created_at
  from public.store_pickup_points point
  where point.store_id = v_store_id
  order by point.is_default desc, point.label;
end;
$$;

create or replace function public.get_public_pickup_points(p_store_slug text)
returns table (
  id uuid, label text, address text, latitude numeric, longitude numeric, contact_phone text
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select point.id, point.label, point.address, point.latitude, point.longitude, point.contact_phone
  from public.store_pickup_points point
  join public.stores store on store.id = point.store_id
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now())
    and point.active
  order by point.is_default desc, point.label;
$$;

create or replace function public.get_public_store_profile(p_store_slug text)
returns table (
  store_name text, business_description text, business_address text, whatsapp text,
  instagram_url text, tiktok_url text, facebook_url text, youtube_url text,
  pickup_address text, pickup_lat numeric, pickup_lng numeric
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select store.name, store.business_description, store.business_address, store.whatsapp,
         store.instagram_url, store.tiktok_url, store.facebook_url, store.youtube_url,
         store.pickup_address, store.pickup_lat, store.pickup_lng
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now())
  limit 1;
$$;

create or replace function public.save_store_profile(
  p_store_slug text,
  p_store_name text,
  p_initials text,
  p_business_description text,
  p_business_address text,
  p_whatsapp text,
  p_logo_url text,
  p_instagram_url text,
  p_tiktok_url text,
  p_facebook_url text,
  p_youtube_url text
)
returns table (
  store_name text, initials text, business_description text, business_address text,
  whatsapp text, logo_url text, instagram_url text, tiktok_url text,
  facebook_url text, youtube_url text
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_name text := left(trim(coalesce(p_store_name, '')), 100);
  v_initials text := left(trim(coalesce(p_initials, '')), 12);
  v_phone text := regexp_replace(coalesce(p_whatsapp, ''), '[^0-9]', '', 'g');
  v_logo text := nullif(trim(coalesce(p_logo_url, '')), '');
  v_instagram text := nullif(trim(coalesce(p_instagram_url, '')), '');
  v_tiktok text := nullif(trim(coalesce(p_tiktok_url, '')), '');
  v_facebook text := nullif(trim(coalesce(p_facebook_url, '')), '');
  v_youtube text := nullif(trim(coalesce(p_youtube_url, '')), '');
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if v_name = '' or v_initials = '' then raise exception 'El nombre comercial y las siglas son obligatorios'; end if;
  if v_phone <> '' and char_length(v_phone) not between 7 and 20 then
    raise exception 'El WhatsApp debe tener entre 7 y 20 dígitos';
  end if;
  if exists (
    select 1 from unnest(array[v_logo, v_instagram, v_tiktok, v_facebook, v_youtube]) as links(url)
    where links.url is not null and (left(lower(links.url), 8) <> 'https://' or char_length(links.url) > 2048)
  ) then raise exception 'Los enlaces del perfil deben usar HTTPS y no superar 2048 caracteres'; end if;

  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and public.is_store_admin(store.id)
  for update;
  if v_store_id is null then raise exception 'No tienes permiso para editar el perfil de esta tienda'; end if;

  return query
  update public.stores store
  set name = v_name,
      brand_initials = v_initials,
      business_description = left(trim(coalesce(p_business_description, '')), 500),
      business_address = left(trim(coalesce(p_business_address, '')), 300),
      whatsapp = v_phone,
      logo_url = v_logo,
      instagram_url = v_instagram,
      tiktok_url = v_tiktok,
      facebook_url = v_facebook,
      youtube_url = v_youtube
  where store.id = v_store_id
  returning store.name, store.brand_initials, store.business_description,
            store.business_address, store.whatsapp, store.logo_url,
            store.instagram_url, store.tiktok_url, store.facebook_url, store.youtube_url;
end;
$$;

create or replace function public.upsert_store_pickup_point(
  p_store_slug text,
  p_id uuid,
  p_label text,
  p_address text,
  p_latitude numeric,
  p_longitude numeric,
  p_contact_phone text,
  p_is_default boolean,
  p_active boolean
)
returns table (
  id uuid, label text, address text, latitude numeric, longitude numeric,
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
    id, store_id, label, address, latitude, longitude, contact_phone,
    is_default, active, updated_at
  ) values (
    coalesce(p_id, gen_random_uuid()), v_store_id, v_label,
    left(trim(coalesce(p_address, '')), 300), p_latitude, p_longitude,
    v_phone, coalesce(p_is_default, false) and coalesce(p_active, true),
    coalesce(p_active, true), now()
  )
  on conflict (id) do update
    set label = excluded.label,
        address = excluded.address,
        latitude = excluded.latitude,
        longitude = excluded.longitude,
        contact_phone = excluded.contact_phone,
        is_default = excluded.is_default,
        active = excluded.active,
        updated_at = excluded.updated_at
  returning store_pickup_points.id into v_id;
  return query
  select point.id, point.label, point.address, point.latitude, point.longitude,
         point.contact_phone, point.is_default, point.active
  from public.store_pickup_points point
  where point.id = v_id and point.store_id = v_store_id;
end;
$$;

create or replace function public.create_public_delivery_v2(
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
  v_zone_name text;
  v_fee numeric(14,2) := 0;
  v_distance numeric;
  v_included_distance numeric := 0;
  v_rate_per_km numeric := 0;
  v_tracking_code text;
  v_quote_number text;
  v_order_total numeric;
  v_address text := left(trim(coalesce(p_address, '')), 500);
  v_notes text := left(trim(coalesce(p_notes, '')), 500);
  v_phone text := regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_reference text := left(trim(coalesce(p_customer_reference, '')), 300);
  v_location_mode text := coalesce(p_customer_location_mode, 'manual');
  v_pickup_id uuid;
  v_pickup_label text;
  v_pickup_address text;
  v_pickup_lat numeric;
  v_pickup_lng numeric;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_fulfillment_type is null or p_fulfillment_type not in ('pickup', 'delivery') then raise exception 'Modalidad de entrega no válida'; end if;
  if p_payment_method is null or p_payment_method not in ('transferencia', 'contra_entrega') then raise exception 'Método de pago no válido'; end if;
  if v_location_mode not in ('pickup', 'current', 'live', 'manual') then raise exception 'Modo de ubicación no válido'; end if;
  if (p_customer_lat is null) <> (p_customer_lng is null)
    or p_customer_lat is not null and (p_customer_lat not between -90 and 90 or p_customer_lng not between -180 and 180) then
    raise exception 'Ubicación GPS no válida';
  end if;

  select store.id, store.pickup_address, store.pickup_lat, store.pickup_lng
  into v_store_id, v_pickup_address, v_pickup_lat, v_pickup_lng
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now());
  if v_store_id is null then raise exception 'La tienda no existe o está inactiva'; end if;

  if p_pickup_point_id is not null then
    select point.id, point.label, point.address, point.latitude, point.longitude
    into v_pickup_id, v_pickup_label, v_pickup_address, v_pickup_lat, v_pickup_lng
    from public.store_pickup_points point
    where point.id = p_pickup_point_id
      and point.store_id = v_store_id
      and point.active;
    if v_pickup_id is null then raise exception 'El punto de recogida ya no está disponible'; end if;
  else
    select point.id, point.label, point.address, point.latitude, point.longitude
    into v_pickup_id, v_pickup_label, v_pickup_address, v_pickup_lat, v_pickup_lng
    from public.store_pickup_points point
    where point.store_id = v_store_id and point.active
    order by point.is_default desc, point.created_at
    limit 1;
    if v_pickup_id is null then v_pickup_label := 'Punto de recogida'; end if;
  end if;

  if p_fulfillment_type = 'delivery' then
    if p_zone_id is null or v_address = '' then
      raise exception 'Selecciona una zona y escribe la dirección de entrega';
    end if;
    if char_length(v_phone) not between 7 and 15 then
      raise exception 'Un WhatsApp válido es obligatorio para enviar actualizaciones del domicilio';
    end if;
    select zone.reference_price, zone.name,
           zone.included_distance_km, zone.distance_rate_per_km
    into v_fee, v_zone_name, v_included_distance, v_rate_per_km
    from public.delivery_zones zone
    where zone.id = p_zone_id and zone.store_id = v_store_id and zone.active;
    if not found then raise exception 'La zona de entrega ya no está disponible'; end if;
    if p_customer_lat is not null and v_pickup_lat is not null then
      v_distance := 6371 * 2 * asin(sqrt(least(1,
        power(sin(radians(p_customer_lat - v_pickup_lat) / 2), 2)
        + cos(radians(v_pickup_lat)) * cos(radians(p_customer_lat))
        * power(sin(radians(p_customer_lng - v_pickup_lng) / 2), 2)
      )));
      v_fee := v_fee
        + ceil(greatest(0, v_distance - coalesce(v_included_distance, 0)))
          * coalesce(v_rate_per_km, 0);
    end if;
  else
    if p_zone_id is not null or v_address <> '' or p_customer_lat is not null then
      raise exception 'La recogida en tienda no debe incluir zona, dirección ni ubicación del domicilio';
    end if;
    v_location_mode := 'pickup';
  end if;

  select quote.quote_number, quote.total
  into v_quote_number, v_order_total
  from public.submit_store_quote(
    p_store_slug,
    nullif(trim(coalesce(p_customer_name, '')), ''),
    nullif(v_phone, ''),
    p_sale_type,
    p_items,
    v_notes
  ) quote;

  v_tracking_code := 'NTW-' || upper(replace(gen_random_uuid()::text, '-', ''));
  insert into public.deliveries (
    store_id, tracking_code, customer_user_id, pickup_point_id, customer_name,
    customer_phone, fulfillment_type, payment_method, payment_status, zone_id,
    estimated_fee, order_total, address, customer_lat, customer_lng,
    customer_location_mode, customer_reference, notes
  ) values (
    v_store_id, v_tracking_code, auth.uid(), v_pickup_id,
    coalesce(nullif(trim(p_customer_name), ''), 'Cliente'),
    v_phone, p_fulfillment_type, p_payment_method,
    case when p_payment_method = 'contra_entrega' then 'cash_on_delivery' else 'pending' end,
    case when p_fulfillment_type = 'delivery' then p_zone_id else null end,
    v_fee, v_order_total, v_address, p_customer_lat, p_customer_lng,
    v_location_mode, v_reference, v_notes
  );

  return query
  select v_tracking_code, v_quote_number, v_order_total, v_fee, p_fulfillment_type,
         v_zone_name, p_payment_method,
         quote.quote_items, quote.notes,
         case when p_payment_method = 'contra_entrega' then 'cash_on_delivery' else 'pending' end,
         v_pickup_id, v_pickup_label, v_pickup_address, v_pickup_lat, v_pickup_lng
  from public.store_quotes quote
  where quote.store_id = v_store_id and quote.quote_number = v_quote_number;
end;
$$;

create or replace function public.update_customer_delivery_location(
  p_tracking_code text,
  p_latitude numeric,
  p_longitude numeric,
  p_active boolean
)
returns table (active boolean, updated_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_delivery public.deliveries%rowtype;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_active and (
    p_latitude is null or p_longitude is null
    or p_latitude not between -90 and 90 or p_longitude not between -180 and 180
  ) then raise exception 'Ubicación GPS no válida'; end if;
  select delivery.* into v_delivery
  from public.deliveries delivery
  where delivery.tracking_code = upper(trim(p_tracking_code))
    and delivery.customer_user_id = auth.uid()
    and (not p_active or (
      delivery.customer_location_mode = 'live'
      and delivery.status in ('pendiente', 'asignado', 'en_camino')
    ))
  for update;
  if v_delivery.id is null then raise exception 'El pedido no está activo o no pertenece a tu cuenta'; end if;
  if p_active then
    insert into public.delivery_customer_locations (
      delivery_id, store_id, customer_user_id, latitude, longitude, updated_at
    ) values (
      v_delivery.id, v_delivery.store_id, auth.uid(), p_latitude, p_longitude, now()
    )
    on conflict (delivery_id) do update
      set latitude = excluded.latitude, longitude = excluded.longitude, updated_at = excluded.updated_at;
    update public.deliveries
    set customer_lat = p_latitude, customer_lng = p_longitude, updated_at = now()
    where id = v_delivery.id and store_id = v_delivery.store_id;
    return query select true, now();
  else
    if v_delivery.customer_location_mode <> 'live' then
      return query select false, null::timestamptz;
      return;
    end if;
    delete from public.delivery_customer_locations
    where delivery_id = v_delivery.id and customer_user_id = auth.uid();
    update public.deliveries
    set customer_lat = null, customer_lng = null, customer_location_mode = 'manual', updated_at = now()
    where id = v_delivery.id and store_id = v_delivery.store_id;
    return query select false, null::timestamptz;
  end if;
end;
$$;

create or replace function public.get_customer_delivery_orders(p_store_slug text)
returns table (
  id uuid, tracking_code text, customer_name text, fulfillment_type text,
  payment_method text, payment_status text, order_total numeric, estimated_fee numeric,
  address text, customer_reference text, customer_location_mode text, status text, created_at timestamptz,
  courier_name text, courier_phone text, courier_lat numeric, courier_lng numeric,
  courier_updated_at timestamptz, pickup_label text, timeline jsonb
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  return query
  select delivery.id, delivery.tracking_code, delivery.customer_name,
         delivery.fulfillment_type, delivery.payment_method, delivery.payment_status,
         delivery.order_total, delivery.estimated_fee, delivery.address,
         delivery.customer_reference, delivery.customer_location_mode, delivery.status, delivery.created_at,
         case when delivery.status in ('asignado', 'en_camino') then courier.name else null end,
         case when delivery.status in ('asignado', 'en_camino') then courier.phone else null end,
         case when delivery.status = 'en_camino'
                    and delivery.courier_updated_at > now() - interval '5 minutes'
              then delivery.courier_lat else null end,
         case when delivery.status = 'en_camino'
                    and delivery.courier_updated_at > now() - interval '5 minutes'
              then delivery.courier_lng else null end,
         case when delivery.status = 'en_camino'
                    and delivery.courier_updated_at > now() - interval '5 minutes'
              then delivery.courier_updated_at else null end,
         coalesce(point.label, 'Punto de recogida'),
         coalesce(events.timeline, '[]'::jsonb)
  from public.deliveries delivery
  join public.stores store on store.id = delivery.store_id
  left join public.couriers courier
    on courier.id = delivery.courier_id and courier.store_id = delivery.store_id
  left join public.store_pickup_points point
    on point.id = delivery.pickup_point_id and point.store_id = delivery.store_id
  left join lateral (
    select jsonb_agg(jsonb_build_object('event', event.status, 'created_at', event.created_at)
                     order by event.created_at) as timeline
    from public.delivery_status_events event
    where event.delivery_id = delivery.id and event.store_id = delivery.store_id
  ) events on true
  where store.slug = lower(trim(p_store_slug))
    and delivery.customer_user_id = auth.uid()
  order by delivery.created_at desc
  limit 50;
end;
$$;

create or replace function public.get_delivery_tracking_details(p_tracking_code text)
returns table (
  status text, fulfillment_type text, zone_name text, payment_method text,
  payment_status text, order_total numeric, courier_name text,
  courier_lat numeric, courier_lng numeric, courier_updated_at timestamptz,
  pickup_label text, pickup_address text, timeline jsonb
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select delivery.status, delivery.fulfillment_type, zone.name,
         delivery.payment_method, delivery.payment_status, delivery.order_total,
         case when delivery.status in ('asignado', 'en_camino') then courier.name else null end,
         case when delivery.status = 'en_camino'
                    and delivery.courier_updated_at > now() - interval '5 minutes'
              then delivery.courier_lat else null end,
         case when delivery.status = 'en_camino'
                    and delivery.courier_updated_at > now() - interval '5 minutes'
              then delivery.courier_lng else null end,
         case when delivery.status = 'en_camino'
                    and delivery.courier_updated_at > now() - interval '5 minutes'
              then delivery.courier_updated_at else null end,
         coalesce(point.label, 'Punto de recogida'), coalesce(point.address, store.pickup_address, ''),
         coalesce((
           select jsonb_agg(jsonb_build_object('event', event.status, 'created_at', event.created_at)
                            order by event.created_at)
           from public.delivery_status_events event
           where event.delivery_id = delivery.id and event.store_id = delivery.store_id
         ), '[]'::jsonb)
  from public.deliveries delivery
  join public.stores store on store.id = delivery.store_id
  left join public.delivery_zones zone
    on zone.id = delivery.zone_id and zone.store_id = delivery.store_id
  left join public.couriers courier
    on courier.id = delivery.courier_id and courier.store_id = delivery.store_id
  left join public.store_pickup_points point
    on point.id = delivery.pickup_point_id and point.store_id = delivery.store_id
  where delivery.tracking_code = upper(trim(p_tracking_code))
  limit 1;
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
  select delivery.status,
         delivery.fulfillment_type,
         zone.name,
         case when delivery.status in ('asignado', 'en_camino') then courier.name else null end,
         case when delivery.status = 'en_camino'
                    and delivery.courier_updated_at > now() - interval '5 minutes'
              then delivery.courier_lat else null end,
         case when delivery.status = 'en_camino'
                    and delivery.courier_updated_at > now() - interval '5 minutes'
              then delivery.courier_lng else null end,
         case when delivery.status = 'en_camino'
                    and delivery.courier_updated_at > now() - interval '5 minutes'
              then delivery.courier_updated_at else null end
  from public.deliveries delivery
  left join public.delivery_zones zone
    on zone.id = delivery.zone_id and zone.store_id = delivery.store_id
  left join public.couriers courier
    on courier.id = delivery.courier_id and courier.store_id = delivery.store_id
  where delivery.tracking_code = upper(trim(p_tracking_code))
  limit 1;
$$;

create or replace function public.get_courier_delivery_operations(p_store_slug text)
returns table (
  id uuid, tracking_code text, customer_name text, customer_phone text,
  fulfillment_type text, payment_method text, estimated_fee numeric, final_fee numeric,
  order_total numeric, address text, customer_reference text, customer_lat numeric,
  customer_lng numeric, zone_name text, status text, created_at timestamptz,
  delivered_at timestamptz, settlement_status text, settled_at timestamptz,
  pickup_arrived_at timestamptz, courier_accepted_at timestamptz,
  product_picked_up_at timestamptz,
  pickup_label text, pickup_address text, pickup_latitude numeric, pickup_longitude numeric
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  return query
  select delivery.id, delivery.tracking_code, delivery.customer_name, delivery.customer_phone,
         delivery.fulfillment_type, delivery.payment_method, delivery.estimated_fee,
         delivery.final_fee, delivery.order_total, delivery.address,
         delivery.customer_reference,
         case when delivery.customer_location_mode = 'live'
              then case when customer_location.updated_at > now() - interval '5 minutes'
                        then customer_location.latitude else null end
              else delivery.customer_lat end,
         case when delivery.customer_location_mode = 'live'
              then case when customer_location.updated_at > now() - interval '5 minutes'
                        then customer_location.longitude else null end
              else delivery.customer_lng end,
         zone.name, delivery.status, delivery.created_at, delivery.delivered_at,
         delivery.settlement_status, delivery.settled_at, delivery.pickup_arrived_at,
         delivery.courier_accepted_at, delivery.product_picked_up_at,
         coalesce(point.label, 'Punto de recogida'),
         coalesce(point.address, store.pickup_address, ''),
         coalesce(point.latitude, store.pickup_lat), coalesce(point.longitude, store.pickup_lng)
  from public.deliveries delivery
  join public.stores store on store.id = delivery.store_id
  join public.courier_accounts account
    on account.store_id = store.id and account.user_id = auth.uid() and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id and courier.id = account.courier_id
       and courier.user_id = auth.uid() and courier.active
       and delivery.courier_id = courier.id
  left join public.delivery_zones zone
    on zone.id = delivery.zone_id and zone.store_id = delivery.store_id
  left join public.store_pickup_points point
    on point.id = delivery.pickup_point_id and point.store_id = delivery.store_id
  left join public.delivery_customer_locations customer_location
    on customer_location.delivery_id = delivery.id
       and customer_location.store_id = delivery.store_id
       and customer_location.customer_user_id = delivery.customer_user_id
  where store.slug = lower(trim(p_store_slug))
    and delivery.status in ('asignado', 'en_camino')
  order by delivery.created_at;
end;
$$;

create or replace function public.set_delivery_payment_status(
  p_store_slug text,
  p_delivery_id uuid,
  p_payment_status text
)
returns table (id uuid, payment_status text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_payment_status not in ('pending', 'paid', 'cash_on_delivery') then
    raise exception 'Estado de pago no válido';
  end if;
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and public.is_store_admin(store.id);
  if v_store_id is null then raise exception 'No tienes permiso para administrar esta tienda'; end if;
  return query
  update public.deliveries delivery
  set payment_status = p_payment_status, updated_at = now()
  where delivery.id = p_delivery_id and delivery.store_id = v_store_id
  returning delivery.id, delivery.payment_status;
  if not found then raise exception 'No se encontró el pedido de esta tienda'; end if;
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
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if (p_lat is null) <> (p_lng is null)
    or p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180) then
    raise exception 'Ubicación GPS no válida';
  end if;
  select store.id, courier.id, courier.availability_status
  into v_store_id, v_courier_id, v_availability_status
  from public.stores store
  join public.courier_accounts account
    on account.store_id = store.id and account.user_id = auth.uid() and account.status = 'active'
  join public.couriers courier
    on courier.store_id = store.id and courier.id = account.courier_id
       and courier.user_id = auth.uid() and courier.active
  where store.slug = lower(trim(p_store_slug))
    and store.active and (store.active_until is null or store.active_until >= now());
  if v_courier_id is null then raise exception 'No tienes un perfil de domiciliario activo para esta tienda'; end if;

  if p_status is null then
    if p_lat is null or v_availability_status <> 'en_ruta' then
      raise exception 'Activa En ruta para actualizar la ubicación de una entrega';
    end if;
    return query
    update public.deliveries delivery
    set courier_lat = p_lat, courier_lng = p_lng, courier_updated_at = now(), updated_at = now()
    where delivery.id = p_delivery_id and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id and delivery.status = 'en_camino'
    returning delivery.id, delivery.status;
  elsif p_status = 'aceptado' then
    return query
    update public.deliveries delivery
    set courier_accepted_at = coalesce(delivery.courier_accepted_at, now()), updated_at = now()
    where delivery.id = p_delivery_id and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id and delivery.status = 'asignado'
    returning delivery.id, delivery.status;
  elsif p_status = 'recogida' then
    if v_availability_status <> 'en_ruta' then
      raise exception 'Cambia tu estado a En ruta antes de iniciar la entrega';
    end if;
    return query
    update public.deliveries delivery
    set pickup_arrived_at = coalesce(delivery.pickup_arrived_at, now()), updated_at = now()
    where delivery.id = p_delivery_id and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id and delivery.status = 'asignado'
      and delivery.courier_accepted_at is not null
    returning delivery.id, delivery.status;
  elsif p_status = 'producto_recogido' then
    if v_availability_status <> 'en_ruta' then
      raise exception 'Cambia tu estado a En ruta antes de confirmar la recogida';
    end if;
    return query
    update public.deliveries delivery
    set product_picked_up_at = coalesce(delivery.product_picked_up_at, now()), updated_at = now()
    where delivery.id = p_delivery_id and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id and delivery.status = 'asignado'
      and delivery.courier_accepted_at is not null and delivery.pickup_arrived_at is not null
    returning delivery.id, delivery.status;
  elsif p_status = 'en_camino' then
    if v_availability_status <> 'en_ruta' then
      raise exception 'Cambia tu estado a En ruta antes de salir hacia el cliente';
    end if;
    return query
    update public.deliveries delivery
    set status = 'en_camino', courier_lat = p_lat, courier_lng = p_lng,
        courier_updated_at = case when p_lat is null then null else now() end, updated_at = now()
    where delivery.id = p_delivery_id and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id and delivery.status = 'asignado'
      and delivery.product_picked_up_at is not null
    returning delivery.id, delivery.status;
  elsif p_status = 'entregado' then
    return query
    update public.deliveries delivery
    set status = 'entregado', updated_at = now()
    where delivery.id = p_delivery_id and delivery.store_id = v_store_id
      and delivery.courier_id = v_courier_id and delivery.status = 'en_camino'
    returning delivery.id, delivery.status;
  else
    raise exception 'Cambio de estado no permitido';
  end if;
  if not found then raise exception 'Entrega no asignada o transición de estado no válida'; end if;
end;
$$;

revoke all on function public.get_store_pickup_points(text) from public, anon;
revoke all on function public.get_public_pickup_points(text) from public;
revoke all on function public.get_public_store_profile(text) from public;
revoke all on function public.save_store_profile(text, text, text, text, text, text, text, text, text, text, text) from public, anon;
revoke all on function public.upsert_store_pickup_point(text, uuid, text, text, numeric, numeric, text, boolean, boolean) from public, anon;
revoke all on function public.create_public_delivery_v2(text, text, text, text, jsonb, text, text, uuid, text, numeric, numeric, text, uuid, text, text) from public;
revoke all on function public.update_customer_delivery_location(text, numeric, numeric, boolean) from public, anon;
revoke all on function public.get_customer_delivery_orders(text) from public, anon;
revoke all on function public.get_delivery_tracking_details(text) from public;
revoke all on function public.get_courier_delivery_operations(text) from public, anon;
revoke all on function public.set_delivery_payment_status(text, uuid, text) from public, anon;
revoke all on function public.courier_update_delivery(text, uuid, text, numeric, numeric) from public;

grant execute on function public.get_store_pickup_points(text) to authenticated;
grant execute on function public.get_public_pickup_points(text) to anon, authenticated;
grant execute on function public.get_public_store_profile(text) to anon, authenticated;
grant execute on function public.save_store_profile(text, text, text, text, text, text, text, text, text, text, text) to authenticated;
grant execute on function public.upsert_store_pickup_point(text, uuid, text, text, numeric, numeric, text, boolean, boolean) to authenticated;
grant execute on function public.create_public_delivery_v2(text, text, text, text, jsonb, text, text, uuid, text, numeric, numeric, text, uuid, text, text) to authenticated;
grant execute on function public.update_customer_delivery_location(text, numeric, numeric, boolean) to authenticated;
grant execute on function public.get_customer_delivery_orders(text) to authenticated;
grant execute on function public.get_delivery_tracking_details(text) to anon, authenticated;
grant execute on function public.get_courier_delivery_operations(text) to authenticated;
grant execute on function public.set_delivery_payment_status(text, uuid, text) to authenticated;
grant execute on function public.courier_update_delivery(text, uuid, text, numeric, numeric) to authenticated;

notify pgrst, 'reload schema';
