create table if not exists public.cash_register_movements (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  location_id uuid not null,
  cash_session_id uuid not null references public.cash_sessions(id) on delete restrict,
  movement_type text not null check (movement_type in ('entrada', 'salida')),
  amount numeric(14,2) not null check (amount > 0),
  reason text not null check (length(btrim(reason)) between 1 and 300),
  idempotency_key uuid not null,
  recorded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  constraint cash_register_movements_store_location_fk
    foreign key (store_id, location_id)
    references public.store_pickup_points(store_id, id) on delete restrict,
  constraint cash_register_movements_store_idempotency_key
    unique (store_id, idempotency_key)
);

create index if not exists cash_register_movements_session_created_idx
  on public.cash_register_movements(store_id, cash_session_id, created_at desc);

alter table public.cash_register_movements enable row level security;

drop policy if exists cash_register_movements_select_staff
  on public.cash_register_movements;
create policy cash_register_movements_select_staff
  on public.cash_register_movements
  for select to authenticated
  using ((select public.is_store_staff(store_id)));

revoke all on table public.cash_register_movements from public, anon, authenticated;
grant select on table public.cash_register_movements to authenticated;

create or replace function public.register_store_cash_movement(
  p_store_id uuid,
  p_cash_session_id uuid,
  p_location_id uuid,
  p_movement_type text,
  p_amount numeric,
  p_reason text,
  p_idempotency_key uuid
)
returns public.cash_register_movements
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_session public.cash_sessions%rowtype;
  v_movement public.cash_register_movements%rowtype;
  v_cash_sales numeric(14,2);
  v_cash_expenses numeric(14,2);
  v_manual_cash_in numeric(14,2);
  v_manual_cash_out numeric(14,2);
  v_expected_cash numeric(14,2);
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'No tienes permiso para registrar movimientos de caja en esta tienda';
  end if;
  if p_idempotency_key is null then
    raise exception 'La clave de idempotencia es obligatoria';
  end if;
  if p_movement_type is null or p_movement_type not in ('entrada', 'salida')
    or p_amount is null or p_amount <= 0
    or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then
    raise exception 'Ingresa un tipo, monto y motivo válidos para el movimiento';
  end if;

  select movement.*
  into v_movement
  from public.cash_register_movements movement
  where movement.store_id = p_store_id
    and movement.idempotency_key = p_idempotency_key;
  if found then
    if v_movement.cash_session_id <> p_cash_session_id
      or v_movement.location_id <> p_location_id
      or v_movement.movement_type <> p_movement_type
      or v_movement.amount <> p_amount
      or v_movement.reason <> btrim(p_reason) then
      raise exception 'La solicitud pendiente ya fue usada con otros datos; verifica el historial antes de continuar';
    end if;
    return v_movement;
  end if;

  select session.*
  into v_session
  from public.cash_sessions session
  where session.id = p_cash_session_id
    and session.store_id = p_store_id
    and session.status = 'open'
  for update;
  if not found then
    raise exception 'La caja no existe o ya está cerrada';
  end if;
  if v_session.location_id is distinct from p_location_id then
    raise exception 'La sede del movimiento no coincide con la sede de caja';
  end if;
  if v_session.opened_by <> auth.uid() and not public.is_store_admin(p_store_id) then
    raise exception 'Solo quien abrió la caja o un administrador puede registrar movimientos';
  end if;
  if p_movement_type = 'salida' then
    select coalesce(sum(sale.total), 0)
    into v_cash_sales
    from public.sales sale
    where sale.cash_session_id = p_cash_session_id
      and sale.store_id = p_store_id
      and sale.payment_method = 'Efectivo'
      and sale.payment_status = 'Pagado';

    select coalesce(sum(expense.amount), 0)
    into v_cash_expenses
    from public.store_expenses expense
    where expense.cash_session_id = p_cash_session_id
      and expense.store_id = p_store_id
      and expense.payment_method = 'Efectivo';

    select
      coalesce(sum(movement.amount) filter (where movement.movement_type = 'entrada'), 0),
      coalesce(sum(movement.amount) filter (where movement.movement_type = 'salida'), 0)
    into v_manual_cash_in, v_manual_cash_out
    from public.cash_register_movements movement
    where movement.cash_session_id = p_cash_session_id
      and movement.store_id = p_store_id;

    v_expected_cash := v_session.opening_cash + v_cash_sales - v_cash_expenses
      + v_manual_cash_in - v_manual_cash_out;
    if p_amount > v_expected_cash then
      raise exception 'La salida supera el efectivo esperado disponible en caja';
    end if;
  end if;

  insert into public.cash_register_movements(
    store_id, location_id, cash_session_id, movement_type, amount, reason,
    idempotency_key, recorded_by
  )
  values (
    p_store_id, p_location_id, p_cash_session_id, p_movement_type, p_amount,
    btrim(p_reason), p_idempotency_key, auth.uid()
  )
  on conflict (store_id, idempotency_key) do nothing
  returning * into v_movement;

  if not found then
    select movement.*
    into v_movement
    from public.cash_register_movements movement
    where movement.store_id = p_store_id
      and movement.idempotency_key = p_idempotency_key;
    if v_movement.cash_session_id <> p_cash_session_id
      or v_movement.location_id <> p_location_id
      or v_movement.movement_type <> p_movement_type
      or v_movement.amount <> p_amount
      or v_movement.reason <> btrim(p_reason) then
      raise exception 'La solicitud pendiente ya fue usada con otros datos; verifica el historial antes de continuar';
    end if;
  end if;
  return v_movement;
end;
$$;

create or replace function public.get_store_cash_session_reconciliation(
  p_store_id uuid,
  p_cash_session_id uuid
)
returns table (
  cash_sales numeric,
  manual_cash_in numeric,
  manual_cash_out numeric,
  expected_cash numeric
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_session public.cash_sessions%rowtype;
  v_cash_sales numeric(14,2);
  v_cash_expenses numeric(14,2);
  v_manual_cash_in numeric(14,2);
  v_manual_cash_out numeric(14,2);
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'No tienes permiso para consultar la conciliación de caja';
  end if;
  select session.*
  into v_session
  from public.cash_sessions session
  where session.id = p_cash_session_id and session.store_id = p_store_id;
  if not found then
    raise exception 'La sesión de caja no existe en esta tienda';
  end if;

  select coalesce(sum(sale.total), 0)
  into v_cash_sales
  from public.sales sale
  where sale.store_id = p_store_id
    and sale.cash_session_id = p_cash_session_id
    and sale.payment_method = 'Efectivo'
    and sale.payment_status = 'Pagado';

  select coalesce(sum(expense.amount), 0)
  into v_cash_expenses
  from public.store_expenses expense
  where expense.store_id = p_store_id
    and expense.cash_session_id = p_cash_session_id
    and expense.payment_method = 'Efectivo';

  select
    coalesce(sum(movement.amount) filter (where movement.movement_type = 'entrada'), 0),
    coalesce(sum(movement.amount) filter (where movement.movement_type = 'salida'), 0)
  into v_manual_cash_in, v_manual_cash_out
  from public.cash_register_movements movement
  where movement.store_id = p_store_id
    and movement.cash_session_id = p_cash_session_id;

  return query
  select
    v_cash_sales,
    v_manual_cash_in,
    v_manual_cash_out,
    v_session.opening_cash + v_cash_sales - v_cash_expenses
      + v_manual_cash_in - v_manual_cash_out;
end;
$$;

create or replace function public.guard_cash_session_update()
returns trigger
language plpgsql
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_cash_sales numeric(14,2);
  v_cash_expenses numeric(14,2);
  v_manual_cash_in numeric(14,2);
  v_manual_cash_out numeric(14,2);
begin
  if new.store_id is distinct from old.store_id
    or new.opened_by is distinct from old.opened_by
    or new.opened_at is distinct from old.opened_at
    or new.opening_cash is distinct from old.opening_cash
    or new.location_id is distinct from old.location_id then
    raise exception 'No se puede cambiar la tienda ni los datos de apertura de caja';
  end if;
  if old.status <> 'open' then
    raise exception 'Una sesión de caja cerrada no se puede modificar';
  end if;
  if new.status = 'closed' then
    select coalesce(sum(sale.total), 0)
    into v_cash_sales
    from public.sales sale
    where sale.cash_session_id = old.id
      and sale.store_id = old.store_id
      and sale.payment_method = 'Efectivo'
      and sale.payment_status = 'Pagado';

    select coalesce(sum(expense.amount), 0)
    into v_cash_expenses
    from public.store_expenses expense
    where expense.cash_session_id = old.id
      and expense.store_id = old.store_id
      and expense.payment_method = 'Efectivo';

    select
      coalesce(sum(movement.amount) filter (where movement.movement_type = 'entrada'), 0),
      coalesce(sum(movement.amount) filter (where movement.movement_type = 'salida'), 0)
    into v_manual_cash_in, v_manual_cash_out
    from public.cash_register_movements movement
    where movement.cash_session_id = old.id
      and movement.store_id = old.store_id;

    new.expected_cash := old.opening_cash + v_cash_sales - v_cash_expenses
      + v_manual_cash_in - v_manual_cash_out;
    new.difference := new.closing_cash - new.expected_cash;
    if new.closed_by is distinct from auth.uid()
      or new.closed_at is null
      or new.closing_cash is null
      or new.expected_cash is null then
      raise exception 'Arqueo de cierre incompleto o inconsistente';
    end if;
  elsif new.status <> 'open'
    or new.closed_by is not null
    or new.closed_at is not null
    or new.closing_cash is not null
    or new.expected_cash is not null
    or new.difference is not null then
    raise exception 'Estado de sesión de caja no válido';
  end if;
  return new;
end;
$$;

drop trigger if exists cash_sessions_guard_update on public.cash_sessions;
create trigger cash_sessions_guard_update
before update on public.cash_sessions
for each row execute function public.guard_cash_session_update();

revoke all on function public.register_store_cash_movement(uuid,uuid,uuid,text,numeric,text,uuid)
  from public, anon, authenticated;
grant execute on function public.register_store_cash_movement(uuid,uuid,uuid,text,numeric,text,uuid)
  to authenticated;
revoke all on function public.get_store_cash_session_reconciliation(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.get_store_cash_session_reconciliation(uuid,uuid)
  to authenticated;

notify pgrst, 'reload schema';
