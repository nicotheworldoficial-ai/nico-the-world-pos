create or replace function public.open_store_cash_session(
  p_store_id uuid,
  p_opening_cash numeric default 0
)
returns public.cash_sessions
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_location_id uuid;
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'No tienes permiso para abrir caja en esta tienda';
  end if;
  if p_opening_cash is null or p_opening_cash < 0 then
    raise exception 'La base de apertura debe ser cero o mayor';
  end if;

  v_location_id := public.ensure_store_default_location(p_store_id);
  return public.open_store_cash_session(p_store_id, p_opening_cash, v_location_id);
end;
$$;

revoke all on function public.open_store_cash_session(uuid,numeric) from public, anon, authenticated;
grant execute on function public.open_store_cash_session(uuid,numeric) to authenticated;

notify pgrst, 'reload schema';
