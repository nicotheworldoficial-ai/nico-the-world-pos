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
  v_reference_count integer;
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

  select count(*) into v_reference_count
  from (
    select 1 from public.cash_sessions c
      where c.store_id=v_store_id and c.location_id=p_id
    union all
    select 1 from public.sales s
      where s.store_id=v_store_id and (s.location_id=p_id or s.fulfillment_location_id=p_id)
    union all
    select 1 from public.store_location_inventory_movements m
      where m.store_id=v_store_id and m.location_id=p_id
    union all
    select 1 from public.cash_register_movements m
      where m.store_id=v_store_id and m.location_id=p_id
  ) references_used;

  if v_reference_count > 0 then
    if v_point.is_default then
      select point.id into v_replacement_id
      from public.store_pickup_points point
      where point.store_id=v_store_id
        and point.id is distinct from p_id
        and point.active
      order by point.created_at
      limit 1
      for update;
      if v_replacement_id is not null then
        update public.store_pickup_points as point
        set is_default=false, updated_at=now()
        where point.store_id=v_store_id;
        update public.store_pickup_points as point
        set is_default=true, updated_at=now()
        where point.id=v_replacement_id and point.store_id=v_store_id;
      end if;
    end if;
    update public.store_pickup_points as point
    set active=false,
        is_default=false,
        updated_at=now()
    where point.id=p_id and point.store_id=v_store_id;
    return true;
  end if;

  delete from public.store_pickup_points as point
  where point.id=p_id and point.store_id=v_store_id;
  return found;
end;
$$;

revoke all on function public.delete_store_pickup_point(text,uuid) from public, anon;
grant execute on function public.delete_store_pickup_point(text,uuid) to authenticated;

notify pgrst, 'reload schema';
