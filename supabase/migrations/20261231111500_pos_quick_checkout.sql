alter table public.sales
  add column if not exists observation text not null default '';

create or replace function public.register_sale_atomic(
  p_store_id uuid,
  p_customer_id uuid,
  p_sale_type text,
  p_payment_method text,
  p_items jsonb,
  p_cash_session_id uuid,
  p_location_id uuid,
  p_fulfillment_location_id uuid,
  p_payment_metadata jsonb,
  p_observation text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_result jsonb;
  v_sale_id uuid;
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'No tienes permiso para registrar ventas en esta tienda';
  end if;

  v_result := public.register_sale_atomic(
    p_store_id,
    p_customer_id,
    p_sale_type,
    p_payment_method,
    p_items,
    p_cash_session_id,
    p_location_id,
    p_fulfillment_location_id,
    p_payment_metadata
  );
  v_sale_id := nullif(v_result ->> 'sale_id', '')::uuid;

  if v_sale_id is null then
    raise exception 'Supabase no devolvió la venta registrada';
  end if;

  update public.sales
  set observation = left(btrim(coalesce(p_observation, '')), 500)
  where id = v_sale_id and store_id = p_store_id;

  if not found then
    raise exception 'No se pudo guardar la observación de la venta';
  end if;

  return v_result;
end;
$$;

revoke all on function public.register_sale_atomic(uuid,uuid,text,text,jsonb,uuid,uuid,uuid,jsonb,text)
  from public, anon;
grant execute on function public.register_sale_atomic(uuid,uuid,text,text,jsonb,uuid,uuid,uuid,jsonb,text)
  to authenticated;

notify pgrst, 'reload schema';
