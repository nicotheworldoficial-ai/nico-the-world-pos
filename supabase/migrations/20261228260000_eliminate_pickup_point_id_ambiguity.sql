create or replace function public.upsert_store_pickup_point(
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
  id uuid,
  label text,
  neighborhood text,
  address text,
  latitude numeric,
  longitude numeric,
  contact_phone text,
  is_default boolean,
  active boolean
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
  v_is_default boolean := coalesce(p_is_default, false) and coalesce(p_active, true);
  v_active boolean := coalesce(p_active, true);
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

  if v_is_default then
    update public.store_pickup_points as point
    set is_default = false, updated_at = now()
    where point.store_id = v_store_id
      and point.is_default
      and point.id is distinct from p_id;
  end if;

  if p_id is null then
    insert into public.store_pickup_points (
      store_id, label, neighborhood, address, latitude, longitude, contact_phone,
      is_default, active, updated_at
    ) values (
      v_store_id, v_label, left(trim(coalesce(p_neighborhood, '')), 100),
      left(trim(coalesce(p_address, '')), 300), p_latitude, p_longitude, v_phone,
      v_is_default, v_active, now()
    )
    returning store_pickup_points.id into v_id;
  else
    update public.store_pickup_points as point
    set label = v_label,
        neighborhood = left(trim(coalesce(p_neighborhood, '')), 100),
        address = left(trim(coalesce(p_address, '')), 300),
        latitude = p_latitude,
        longitude = p_longitude,
        contact_phone = v_phone,
        is_default = v_is_default,
        active = v_active,
        updated_at = now()
    where point.id = p_id and point.store_id = v_store_id
    returning point.id into v_id;
  end if;

  return query
  select point.id, point.label, point.neighborhood, point.address,
         point.latitude, point.longitude, point.contact_phone, point.is_default, point.active
  from public.store_pickup_points point
  where point.id = v_id and point.store_id = v_store_id;
end;
$$;

create or replace function public.delete_store_pickup_point(p_store_slug text, p_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_point public.store_pickup_points%rowtype;
  v_replacement_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and public.is_store_admin(store.id)
  for update;
  if v_store_id is null then raise exception 'No tienes permiso para administrar esta tienda'; end if;
  select * into v_point
  from public.store_pickup_points point
  where point.id = p_id and point.store_id = v_store_id
  for update;
  if v_point.id is null then raise exception 'El punto de recogida no existe'; end if;

  if v_point.is_default then
    select point.id into v_replacement_id
    from public.store_pickup_points point
    where point.store_id = v_store_id
      and point.id is distinct from p_id
      and point.active
    order by point.created_at
    limit 1
    for update;
    if v_replacement_id is not null then
      update public.store_pickup_points as point
      set is_default = false, updated_at = now()
      where point.store_id = v_store_id;
      update public.store_pickup_points as point
      set is_default = true, updated_at = now()
      where point.id = v_replacement_id and point.store_id = v_store_id;
    end if;
  end if;

  delete from public.store_pickup_points as point
  where point.id = p_id and point.store_id = v_store_id;
  return found;
end;
$$;

revoke all on function public.upsert_store_pickup_point(text,uuid,text,text,text,numeric,numeric,text,boolean,boolean) from public, anon;
grant execute on function public.upsert_store_pickup_point(text,uuid,text,text,text,numeric,numeric,text,boolean,boolean) to authenticated;
revoke all on function public.delete_store_pickup_point(text,uuid) from public, anon;
grant execute on function public.delete_store_pickup_point(text,uuid) to authenticated;

notify pgrst, 'reload schema';
