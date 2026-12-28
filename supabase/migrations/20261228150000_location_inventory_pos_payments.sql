create table if not exists public.store_location_inventory (
  store_id uuid not null,
  location_id uuid not null,
  product_id uuid not null,
  sku text not null,
  quantity integer not null default 0 check (quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (store_id, location_id, product_id),
  foreign key (store_id, location_id)
    references public.store_pickup_points(store_id, id) on delete cascade,
  foreign key (store_id, product_id)
    references public.products(store_id, id) on delete cascade
);

create table if not exists public.store_location_inventory_movements (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  location_id uuid not null,
  product_id uuid,
  sku text not null,
  movement_type text not null,
  quantity_change integer not null,
  balance_after integer not null check (balance_after >= 0),
  unit_cost_snapshot numeric(14,2) not null default 0 check (unit_cost_snapshot >= 0),
  reference_type text not null default '',
  reference_id uuid,
  detail text not null default '',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (store_id, location_id)
    references public.store_pickup_points(store_id, id)
);

create index if not exists store_location_inventory_lookup_idx
  on public.store_location_inventory(store_id, location_id, sku);
create index if not exists store_location_movements_history_idx
  on public.store_location_inventory_movements(store_id, location_id, created_at desc);
alter table public.store_location_inventory enable row level security;
alter table public.store_location_inventory_movements enable row level security;
revoke all on public.store_location_inventory, public.store_location_inventory_movements
  from public, anon, authenticated;
grant select on public.store_location_inventory, public.store_location_inventory_movements
  to authenticated;
drop policy if exists store_location_inventory_select_member on public.store_location_inventory;
create policy store_location_inventory_select_member
  on public.store_location_inventory for select to authenticated
  using ((select public.is_store_member(store_id)));
drop policy if exists store_location_movements_select_member on public.store_location_inventory_movements;
create policy store_location_movements_select_member
  on public.store_location_inventory_movements for select to authenticated
  using ((select public.is_store_member(store_id)));

insert into public.store_pickup_points(store_id, label, address, latitude, longitude, is_default, active)
select store.id, 'Sede principal', coalesce(store.pickup_address, ''), store.pickup_lat, store.pickup_lng, true, true
from public.stores store
where not exists (
  select 1 from public.store_pickup_points point
  where point.store_id = store.id and point.is_default and point.active
);

with stock_backfill as (
  insert into public.store_location_inventory(store_id, location_id, product_id, sku, quantity)
  select product.store_id, point.id, product.id, product.sku, product.stock
  from public.products product
  join lateral (
    select pickup.id
    from public.store_pickup_points pickup
    where pickup.store_id = product.store_id and pickup.active
    order by pickup.is_default desc, pickup.created_at, pickup.id
    limit 1
  ) point on true
  on conflict (store_id, location_id, product_id) do nothing
  returning store_id, location_id, product_id, sku, quantity
)
insert into public.store_location_inventory_movements(
  store_id, location_id, product_id, sku, movement_type,
  quantity_change, balance_after, unit_cost_snapshot, reference_type, detail
)
select stock.store_id, stock.location_id, stock.product_id, stock.sku, 'Backfill inicial',
       stock.quantity, stock.quantity, product.supplier_cost, 'migration',
       'Migración de stock agregado preexistente a sede principal'
from stock_backfill stock
join public.products product on product.store_id = stock.store_id and product.id = stock.product_id
where stock.quantity > 0;

alter table public.cash_sessions
  add column if not exists location_id uuid;
alter table public.sales
  add column if not exists location_id uuid,
  add column if not exists fulfillment_location_id uuid,
  add column if not exists fulfillment_status text not null default 'completado';

-- Historical sessions need a location too; the runtime guard intentionally freezes closed sessions.
alter table public.cash_sessions disable trigger cash_sessions_guard_update;

update public.cash_sessions cash
set location_id = (
  select pickup.id from public.store_pickup_points pickup
  where pickup.store_id = cash.store_id and pickup.active
  order by pickup.is_default desc, pickup.created_at, pickup.id limit 1
)
where cash.location_id is null;

alter table public.cash_sessions enable trigger cash_sessions_guard_update;

update public.sales sale
set location_id = cash.location_id,
    fulfillment_location_id = cash.location_id
from public.cash_sessions cash
where cash.id = sale.cash_session_id and sale.location_id is null;

update public.sales sale
set location_id = (
      select pickup.id from public.store_pickup_points pickup
      where pickup.store_id = sale.store_id and pickup.active
      order by pickup.is_default desc, pickup.created_at, pickup.id limit 1
    ),
    fulfillment_location_id = (
      select pickup.id from public.store_pickup_points pickup
      where pickup.store_id = sale.store_id and pickup.active
      order by pickup.is_default desc, pickup.created_at, pickup.id limit 1
    )
where sale.location_id is null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cash_sessions_store_location_fk' and conrelid = 'public.cash_sessions'::regclass) then
    alter table public.cash_sessions add constraint cash_sessions_store_location_fk
      foreign key (store_id, location_id) references public.store_pickup_points(store_id, id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sales_store_location_fk' and conrelid = 'public.sales'::regclass) then
    alter table public.sales add constraint sales_store_location_fk
      foreign key (store_id, location_id) references public.store_pickup_points(store_id, id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sales_store_fulfillment_location_fk' and conrelid = 'public.sales'::regclass) then
    alter table public.sales add constraint sales_store_fulfillment_location_fk
      foreign key (store_id, fulfillment_location_id) references public.store_pickup_points(store_id, id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sales_fulfillment_status_valid' and conrelid = 'public.sales'::regclass) then
    alter table public.sales add constraint sales_fulfillment_status_valid
      check (fulfillment_status in ('completado', 'pendiente_despacho', 'listo_retiro', 'entregado', 'cancelado'));
  end if;
end
$$;

create index if not exists cash_sessions_open_location_idx
  on public.cash_sessions(store_id, location_id) where status = 'open';

create or replace function public.ensure_store_default_location(p_store_id uuid)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_location_id uuid;
begin
  select point.id into v_location_id
  from public.store_pickup_points point
  where point.store_id = p_store_id and point.active and point.is_default
  limit 1;
  if v_location_id is null then
    insert into public.store_pickup_points(store_id, label, address, is_default, active)
    values (p_store_id, 'Sede principal', '', true, true)
    returning id into v_location_id;
  end if;
  return v_location_id;
end;
$$;

create or replace function public.sync_legacy_product_stock_to_location()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_location_id uuid;
  v_delta integer;
  v_balance integer;
begin
  if current_setting('app.location_stock_sync', true) = 'on' then return new; end if;
  v_location_id := public.ensure_store_default_location(new.store_id);
  if tg_op = 'INSERT' then
    insert into public.store_location_inventory(store_id, location_id, product_id, sku, quantity)
    values (new.store_id, v_location_id, new.id, new.sku, new.stock)
    on conflict (store_id, location_id, product_id) do nothing;
    if new.stock > 0 then
      insert into public.store_location_inventory_movements(
        store_id, location_id, product_id, sku, movement_type, quantity_change,
        balance_after, unit_cost_snapshot, reference_type, detail, created_by
      ) values (
        new.store_id, v_location_id, new.id, new.sku, 'Inventario inicial',
        new.stock, new.stock, new.supplier_cost, 'product', 'Producto creado', auth.uid()
      );
    end if;
    return new;
  end if;

  if new.stock is distinct from old.stock then
    v_delta := new.stock - old.stock;
    insert into public.store_location_inventory(store_id, location_id, product_id, sku, quantity)
    values (new.store_id, v_location_id, new.id, new.sku, 0)
    on conflict (store_id, location_id, product_id) do nothing;
    update public.store_location_inventory
    set quantity = quantity + v_delta, sku = new.sku, updated_at = now()
    where store_id = new.store_id and location_id = v_location_id and product_id = new.id
      and quantity + v_delta >= 0
    returning quantity into v_balance;
    if not found then
      raise exception 'La reducción supera las existencias disponibles en la sede principal';
    end if;
    insert into public.store_location_inventory_movements(
      store_id, location_id, product_id, sku, movement_type, quantity_change,
      balance_after, unit_cost_snapshot, reference_type, detail, created_by
    ) values (
      new.store_id, v_location_id, new.id, new.sku, 'Ajuste de inventario',
      v_delta, v_balance, new.supplier_cost, 'product', 'Ajuste manual desde el inventario', auth.uid()
    );
  end if;
  return new;
end;
$$;

drop trigger if exists products_sync_location_stock on public.products;
create trigger products_sync_location_stock
after insert or update of stock on public.products
for each row execute function public.sync_legacy_product_stock_to_location();

create or replace function public.get_store_locations(p_store_slug text)
returns table (id uuid, label text, address text, is_default boolean, active boolean)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid;
begin
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug)) and public.is_store_staff(store.id);
  if v_store_id is null then raise exception 'No tienes acceso a las sedes de esta tienda'; end if;
  return query
  select point.id, point.label, point.address, point.is_default, point.active
  from public.store_pickup_points point
  where point.store_id = v_store_id
  order by point.is_default desc, point.label, point.id;
end;
$$;

create or replace function public.get_store_location_inventory(p_store_slug text, p_location_id uuid)
returns table (sku text, product_name text, quantity integer)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid;
begin
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug)) and public.is_store_staff(store.id);
  if v_store_id is null then raise exception 'No tienes acceso al inventario de esta tienda'; end if;
  if not exists (
    select 1 from public.store_pickup_points point
    where point.id = p_location_id and point.store_id = v_store_id and point.active
  ) then raise exception 'La sede no existe o está inactiva'; end if;
  return query
  select product.sku, product.name, coalesce(stock.quantity, 0)
  from public.products product
  left join public.store_location_inventory stock
    on stock.store_id = product.store_id and stock.product_id = product.id
    and stock.location_id = p_location_id
  where product.store_id = v_store_id
  order by product.name;
end;
$$;

create or replace function public.adjust_store_location_inventory(
  p_store_slug text, p_location_id uuid, p_sku text, p_quantity integer, p_detail text default ''
)
returns integer
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_product public.products%rowtype;
  v_old_quantity integer;
  v_new_quantity integer;
  v_delta integer;
begin
  select store.id into v_store_id from public.stores store
  where store.slug = lower(trim(p_store_slug)) and public.is_store_admin(store.id);
  if v_store_id is null then raise exception 'Solo propietarios o administradores pueden ajustar existencias'; end if;
  if p_quantity is null or p_quantity < 0 then raise exception 'La cantidad debe ser cero o mayor'; end if;
  select * into v_product from public.products
  where store_id = v_store_id and sku = trim(p_sku) for update;
  if not found then raise exception 'Producto no encontrado'; end if;
  if not exists (select 1 from public.store_pickup_points where id = p_location_id and store_id = v_store_id and active) then
    raise exception 'La sede no existe o está inactiva';
  end if;
  insert into public.store_location_inventory(store_id, location_id, product_id, sku, quantity)
  values (v_store_id, p_location_id, v_product.id, v_product.sku, 0)
  on conflict (store_id, location_id, product_id) do nothing;
  select quantity into v_old_quantity from public.store_location_inventory
  where store_id = v_store_id and location_id = p_location_id and product_id = v_product.id for update;
  v_delta := p_quantity - v_old_quantity;
  update public.store_location_inventory set quantity = p_quantity, updated_at = now()
  where store_id = v_store_id and location_id = p_location_id and product_id = v_product.id;
  insert into public.store_location_inventory_movements(
    store_id, location_id, product_id, sku, movement_type, quantity_change,
    balance_after, unit_cost_snapshot, reference_type, detail, created_by
  ) values (
    v_store_id, p_location_id, v_product.id, v_product.sku, 'Ajuste por sede', v_delta,
    p_quantity, v_product.supplier_cost, 'manual', coalesce(nullif(trim(p_detail), ''), 'Ajuste de existencias por administrador'), auth.uid()
  );
  perform set_config('app.location_stock_sync', 'on', true);
  select coalesce(sum(quantity), 0)::integer into v_new_quantity
  from public.store_location_inventory where store_id = v_store_id and product_id = v_product.id;
  update public.products set stock = v_new_quantity, updated_at = now()
  where store_id = v_store_id and id = v_product.id;
  perform set_config('app.location_stock_sync', 'off', true);
  return p_quantity;
end;
$$;

alter table public.payments
  add column if not exists status text not null default 'conciliado',
  add column if not exists payment_reference text not null default '',
  add column if not exists provider_profile text not null default '',
  add column if not exists voucher_url text not null default '';

alter table public.sales drop constraint if exists sales_payment_method_check;
alter table public.sales add constraint sales_payment_method_check
  check (payment_method in ('Efectivo', 'Nequi', 'Bancolombia', 'Crédito', 'Tarjeta POS', 'QR', 'Transferencia'));
alter table public.payments drop constraint if exists payments_method_check;
alter table public.payments add constraint payments_method_check
  check (method in ('Efectivo', 'Nequi', 'Bancolombia', 'Crédito', 'Tarjeta POS', 'QR', 'Transferencia'));
alter table public.payments drop constraint if exists payments_status_check;
alter table public.payments add constraint payments_status_check
  check (status in ('pendiente_verificacion', 'conciliado', 'anulado'));
alter table public.sales drop constraint if exists sales_payment_status_check;
alter table public.sales add constraint sales_payment_status_check
  check (payment_status in ('Pagado', 'Pendiente', 'pendiente_verificacion', 'conciliado', 'anulado'));

alter table public.cash_sessions
  alter column location_id set not null;
alter table public.sales
  alter column location_id set not null,
  alter column fulfillment_location_id set not null;

revoke all on function public.ensure_store_default_location(uuid) from public, anon, authenticated;
revoke all on function public.sync_legacy_product_stock_to_location() from public, anon, authenticated;
revoke all on function public.get_store_locations(text) from public, anon, authenticated;
revoke all on function public.get_store_location_inventory(text,uuid) from public, anon, authenticated;
revoke all on function public.adjust_store_location_inventory(text,uuid,text,integer,text) from public, anon, authenticated;
grant execute on function public.get_store_locations(text) to authenticated;
grant execute on function public.get_store_location_inventory(text,uuid) to authenticated;
grant execute on function public.adjust_store_location_inventory(text,uuid,text,integer,text) to authenticated;

create or replace function public.open_store_cash_session(
  p_store_id uuid, p_opening_cash numeric, p_location_id uuid
)
returns public.cash_sessions
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_session public.cash_sessions%rowtype;
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'No tienes permiso para abrir caja en esta tienda';
  end if;
  if p_opening_cash is null or p_opening_cash < 0 then raise exception 'La base de apertura debe ser cero o mayor'; end if;
  if not exists (
    select 1 from public.store_pickup_points point
    where point.id = p_location_id and point.store_id = p_store_id and point.active
  ) then raise exception 'Selecciona una sede activa para abrir caja'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_store_id::text || ':' || p_location_id::text, 0));
  select * into v_session from public.cash_sessions
  where store_id = p_store_id and location_id = p_location_id and status = 'open'
  order by opened_at desc limit 1 for update;
  if v_session.id is not null then return v_session; end if;
  insert into public.cash_sessions(store_id, location_id, opened_by, opening_cash, status)
  values (p_store_id, p_location_id, auth.uid(), p_opening_cash, 'open')
  returning * into v_session;
  return v_session;
end;
$$;

create or replace function public.open_store_cash_session(p_store_id uuid, p_opening_cash numeric default 0)
returns public.cash_sessions
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_location_id uuid;
begin
  v_location_id := public.ensure_store_default_location(p_store_id);
  return public.open_store_cash_session(p_store_id, p_opening_cash, v_location_id);
end;
$$;

create or replace function public.close_store_cash_session(
  p_store_id uuid, p_cash_session_id uuid, p_closing_cash numeric, p_expected_cash numeric
)
returns public.cash_sessions
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_session public.cash_sessions%rowtype;
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'No tienes permiso para cerrar caja en esta tienda';
  end if;
  if p_closing_cash is null or p_closing_cash < 0 or p_expected_cash is null or p_expected_cash < 0 then
    raise exception 'Los valores de cierre deben ser cero o mayores';
  end if;
  select * into v_session from public.cash_sessions
  where id = p_cash_session_id and store_id = p_store_id and status = 'open'
  for update;
  if not found then raise exception 'La caja no existe o ya está cerrada'; end if;
  if v_session.opened_by <> auth.uid() and not public.is_store_admin(p_store_id) then
    raise exception 'Solo quien abrió la caja o un administrador puede cerrarla';
  end if;
  update public.cash_sessions
  set closed_by = auth.uid(), closing_cash = p_closing_cash, expected_cash = p_expected_cash,
      difference = p_closing_cash - p_expected_cash, status = 'closed', closed_at = now()
  where id = v_session.id returning * into v_session;
  return v_session;
end;
$$;

revoke insert, update, delete on public.cash_sessions from public, anon, authenticated;
grant select on public.cash_sessions to authenticated;
revoke all on function public.open_store_cash_session(uuid,numeric,uuid) from public, anon;
revoke all on function public.open_store_cash_session(uuid,numeric) from public, anon;
revoke all on function public.close_store_cash_session(uuid,uuid,numeric,numeric) from public, anon;
grant execute on function public.open_store_cash_session(uuid,numeric,uuid) to authenticated;
grant execute on function public.open_store_cash_session(uuid,numeric) to authenticated;
grant execute on function public.close_store_cash_session(uuid,uuid,numeric,numeric) to authenticated;

drop function if exists public.register_sale_atomic(uuid,uuid,text,text,jsonb,uuid,uuid,uuid,jsonb);
create function public.register_sale_atomic(
  p_store_id uuid,
  p_customer_id uuid,
  p_sale_type text,
  p_payment_method text,
  p_items jsonb,
  p_cash_session_id uuid,
  p_location_id uuid,
  p_fulfillment_location_id uuid,
  p_payment_metadata jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_item jsonb;
  v_cash public.cash_sessions%rowtype;
  v_product public.products%rowtype;
  v_location_stock public.store_location_inventory%rowtype;
  v_quantity integer;
  v_unit_price numeric(14,2);
  v_sale_id uuid;
  v_sale_number text;
  v_customer_name text;
  v_customer_phone text;
  v_total numeric(14,2) := 0;
  v_cost_total numeric(14,2) := 0;
  v_payment_status text;
  v_method text;
  v_pay_status text;
  v_reference text;
  v_provider text;
  v_voucher text;
begin
  if auth.uid() is null or not public.is_store_staff(p_store_id) then
    raise exception 'No tienes permiso para registrar ventas en esta tienda';
  end if;
  if p_sale_type is null or p_sale_type not in ('Detal', 'Mayorista') then raise exception 'Tipo de venta inválido'; end if;
  v_method := case p_payment_method
    when 'cash' then 'Efectivo'
    when 'card_pos' then 'Tarjeta POS'
    when 'qr' then 'QR'
    when 'transfer' then 'Transferencia'
    when 'credit' then 'Crédito'
    else p_payment_method
  end;
  if v_method is null or v_method not in ('Efectivo', 'Nequi', 'Bancolombia', 'Crédito', 'Tarjeta POS', 'QR', 'Transferencia') then
    raise exception 'Método de pago inválido';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Agrega al menos un producto';
  end if;
  if not exists (
    select 1 from public.stores store
    where store.id = p_store_id and store.active
      and (store.active_until is null or store.active_until >= now())
  ) then raise exception 'La tienda está inactiva o vencida'; end if;
  if not exists (
    select 1 from public.store_pickup_points point
    where point.id = p_location_id and point.store_id = p_store_id and point.active
  ) then raise exception 'Selecciona una sede activa para registrar la venta'; end if;
  if not exists (
    select 1 from public.store_pickup_points point
    where point.id = p_fulfillment_location_id and point.store_id = p_store_id and point.active
  ) then raise exception 'La sede de despacho no existe o está inactiva'; end if;
  select * into v_cash from public.cash_sessions cash
  where cash.id = p_cash_session_id and cash.store_id = p_store_id
    and cash.location_id = p_location_id and cash.status = 'open'
  for update;
  if not found then raise exception 'Abre la caja de la sede seleccionada antes de registrar la venta'; end if;

  if p_customer_id is not null then
    select customer.name, customer.phone into v_customer_name, v_customer_phone
    from public.customers customer
    where customer.id = p_customer_id and customer.store_id = p_store_id;
    if not found then raise exception 'Cliente inválido'; end if;
  end if;
  if v_method = 'Crédito' and p_customer_id is null then raise exception 'La venta a crédito requiere un cliente'; end if;

  v_payment_status := case
    when v_method = 'Crédito' then 'Pendiente'
    when v_method in ('Tarjeta POS', 'QR', 'Transferencia', 'Nequi', 'Bancolombia') then 'pendiente_verificacion'
    else 'Pagado'
  end;
  v_pay_status := case when v_method = 'Efectivo' then 'conciliado'
    when v_method = 'Crédito' then 'pendiente_verificacion'
    else 'pendiente_verificacion' end;
  v_reference := left(coalesce(p_payment_metadata ->> 'reference', ''), 160);
  v_provider := left(coalesce(p_payment_metadata ->> 'provider_profile', ''), 80);
  v_voucher := left(coalesce(p_payment_metadata ->> 'voucher_url', ''), 1000);
  if v_voucher <> '' and v_voucher !~ '^https://[^[:space:]]+$' then
    raise exception 'El voucher debe ser una URL HTTPS válida';
  end if;

  v_sale_number := 'V-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
  insert into public.sales(
    store_id, sale_number, customer_id, customer_name, customer_phone, sale_type, payment_method,
    payment_status, total, supplier_cost_total, gross_profit, cash_session_id, location_id,
    fulfillment_location_id, fulfillment_status, created_by
  ) values (
    p_store_id, v_sale_number, p_customer_id, v_customer_name, v_customer_phone, p_sale_type,
    v_method, v_payment_status, 0, 0, 0, p_cash_session_id, p_location_id,
    p_fulfillment_location_id,
    case when p_fulfillment_location_id = p_location_id then 'completado' else 'pendiente_despacho' end,
    auth.uid()
  ) returning id into v_sale_id;

  for v_item in select value from jsonb_array_elements(p_items) as items(value)
  loop
    if coalesce(trim(v_item ->> 'sku'), '') = '' then raise exception 'SKU inválido'; end if;
    begin
      v_quantity := (v_item ->> 'quantity')::integer;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Cantidad inválida para %', v_item ->> 'sku';
    end;
    if v_quantity is null or v_quantity < 1 then raise exception 'La cantidad debe ser mayor que cero'; end if;

    select * into v_product from public.products product
    where product.store_id = p_store_id and product.sku = trim(v_item ->> 'sku')
    for update;
    if not found or v_product.status <> 'Activo' then
      raise exception 'Producto no encontrado o no activo: %', v_item ->> 'sku';
    end if;
    select * into v_location_stock from public.store_location_inventory stock
    where stock.store_id = p_store_id and stock.location_id = p_fulfillment_location_id
      and stock.product_id = v_product.id for update;
    if not found or v_location_stock.quantity < v_quantity then
      raise exception 'Existencias insuficientes en la sede de despacho para %', v_product.name;
    end if;
    if p_sale_type = 'Mayorista' then v_unit_price := v_product.wholesale_price;
    else v_unit_price := v_product.retail_price; end if;

    update public.store_location_inventory
    set quantity = quantity - v_quantity, updated_at = now()
    where store_id = p_store_id and location_id = p_fulfillment_location_id
      and product_id = v_product.id;
    insert into public.store_location_inventory_movements(
      store_id, location_id, product_id, sku, movement_type, quantity_change, balance_after,
      unit_cost_snapshot, reference_type, reference_id, detail, created_by
    ) values (
      p_store_id, p_fulfillment_location_id, v_product.id, v_product.sku, 'Venta POS',
      -v_quantity, v_location_stock.quantity - v_quantity, v_product.supplier_cost,
      'sale', v_sale_id, v_method, auth.uid()
    );
    perform set_config('app.location_stock_sync', 'on', true);
    update public.products
    set stock = greatest(0, stock - v_quantity), updated_at = now()
    where id = v_product.id and store_id = p_store_id;
    perform set_config('app.location_stock_sync', 'off', true);

    insert into public.sale_items(
      store_id, sale_id, product_id, sku, name, variant, quantity, unit_price,
      supplier_unit_cost, subtotal, line_total, unit_cost_snapshot, gross_profit_snapshot,
      store_sales_mode_snapshot, fulfillment_source, pack_label, units_per_pack
    ) values (
      p_store_id, v_sale_id, v_product.id, v_product.sku, v_product.name,
      nullif(trim(coalesce(v_item ->> 'variant', '')), ''), v_quantity, v_unit_price,
      v_product.supplier_cost, v_unit_price * v_quantity, v_unit_price * v_quantity,
      v_product.supplier_cost,
      (v_unit_price - v_product.supplier_cost) * v_quantity,
      jsonb_build_object('sale_type', p_sale_type, 'location_id', p_location_id,
        'fulfillment_location_id', p_fulfillment_location_id),
      'own_stock', 'Unidad', 1
    );
    v_total := v_total + v_unit_price * v_quantity;
    v_cost_total := v_cost_total + v_product.supplier_cost * v_quantity;
  end loop;

  if v_method = 'Crédito' then
    update public.customers set balance = balance + v_total, updated_at = now()
    where id = p_customer_id and store_id = p_store_id;
    if (select customer.balance from public.customers customer where customer.id = p_customer_id and customer.store_id = p_store_id)
       > (select customer.credit_limit from public.customers customer where customer.id = p_customer_id and customer.store_id = p_store_id)
    then raise exception 'La venta supera el cupo de crédito del cliente'; end if;
  end if;
  if v_method <> 'Crédito' then
    insert into public.payments(
      store_id, customer_id, sale_id, amount, method, remaining_balance,
      status, payment_reference, provider_profile, voucher_url, created_by
    ) values (
      p_store_id, p_customer_id, v_sale_id, v_total, v_method, 0,
      v_pay_status, v_reference, v_provider, v_voucher, auth.uid()
    );
  end if;
  update public.sales set total = v_total, supplier_cost_total = v_cost_total,
    gross_profit = v_total - v_cost_total where id = v_sale_id;
  return jsonb_build_object(
    'sale_id', v_sale_id, 'sale_number', v_sale_number, 'total', v_total,
    'supplier_cost_total', v_cost_total, 'gross_profit', v_total - v_cost_total,
    'payment_status', v_payment_status, 'fulfillment_status',
    case when p_fulfillment_location_id = p_location_id then 'completado' else 'pendiente_despacho' end,
    'payment_review_status', v_pay_status
  );
end;
$$;

create or replace function public.register_sale_atomic(
  p_store_id uuid, p_customer_id uuid, p_sale_type text, p_payment_method text,
  p_items jsonb, p_cash_session_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_location_id uuid;
begin
  select cash.location_id into v_location_id
  from public.cash_sessions cash
  where cash.id = p_cash_session_id and cash.store_id = p_store_id and cash.status = 'open';
  if v_location_id is null then raise exception 'Abre la caja en una sede antes de registrar la venta'; end if;
  return public.register_sale_atomic(
    p_store_id, p_customer_id, p_sale_type, p_payment_method, p_items,
    p_cash_session_id, v_location_id, v_location_id, '{}'::jsonb
  );
end;
$$;

revoke all on function public.register_sale_atomic(uuid,uuid,text,text,jsonb,uuid,uuid,uuid,jsonb) from public, anon;
revoke all on function public.register_sale_atomic(uuid,uuid,text,text,jsonb,uuid) from public, anon;
grant execute on function public.register_sale_atomic(uuid,uuid,text,text,jsonb,uuid,uuid,uuid,jsonb) to authenticated;
grant execute on function public.register_sale_atomic(uuid,uuid,text,text,jsonb,uuid) to authenticated;

create table if not exists public.store_location_transfers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  source_location_id uuid not null,
  destination_location_id uuid not null,
  status text not null default 'requested',
  total_value numeric(14,2) not null default 0 check (total_value >= 0),
  note text not null default '',
  requested_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  received_by uuid references auth.users(id),
  requested_at timestamptz not null default now(),
  approved_at timestamptz,
  received_at timestamptz,
  unique (store_id, id),
  foreign key (store_id, source_location_id) references public.store_pickup_points(store_id, id),
  foreign key (store_id, destination_location_id) references public.store_pickup_points(store_id, id),
  check (source_location_id <> destination_location_id),
  check (status in ('requested', 'in_transit', 'received', 'rejected', 'cancelled'))
);

create table if not exists public.store_location_transfer_items (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null,
  transfer_id uuid not null,
  product_id uuid not null,
  sku text not null,
  product_name text not null,
  quantity integer not null check (quantity > 0),
  unit_cost_snapshot numeric(14,2) not null check (unit_cost_snapshot >= 0),
  unique (store_id, transfer_id, id),
  foreign key (store_id, transfer_id)
    references public.store_location_transfers(store_id, id) on delete cascade,
  foreign key (store_id, product_id)
    references public.products(store_id, id)
);

alter table public.store_location_transfers enable row level security;
alter table public.store_location_transfer_items enable row level security;
revoke all on public.store_location_transfers, public.store_location_transfer_items from public, anon, authenticated;
grant select on public.store_location_transfers, public.store_location_transfer_items to authenticated;
drop policy if exists store_location_transfers_select_member on public.store_location_transfers;
create policy store_location_transfers_select_member on public.store_location_transfers
  for select to authenticated using ((select public.is_store_member(store_id)));
drop policy if exists store_location_transfer_items_select_member on public.store_location_transfer_items;
create policy store_location_transfer_items_select_member on public.store_location_transfer_items
  for select to authenticated using ((select public.is_store_member(store_id)));

create or replace function public.request_store_location_transfer(
  p_store_slug text, p_source_location_id uuid, p_destination_location_id uuid,
  p_items jsonb, p_note text default ''
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_transfer_id uuid;
  v_item jsonb;
  v_product public.products%rowtype;
  v_qty integer;
  v_total numeric(14,2) := 0;
begin
  select store.id into v_store_id from public.stores store
  where store.slug = lower(trim(p_store_slug)) and public.is_store_staff(store.id);
  if v_store_id is null then raise exception 'No tienes acceso para solicitar traslados'; end if;
  if p_source_location_id = p_destination_location_id then raise exception 'El origen y destino deben ser sedes distintas'; end if;
  if not exists (select 1 from public.store_pickup_points where id=p_source_location_id and store_id=v_store_id and active)
     or not exists (select 1 from public.store_pickup_points where id=p_destination_location_id and store_id=v_store_id and active) then
    raise exception 'El origen o destino no es una sede activa de esta tienda';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Agrega al menos un producto al traslado';
  end if;
  insert into public.store_location_transfers(
    store_id, source_location_id, destination_location_id, note, requested_by
  ) values (v_store_id, p_source_location_id, p_destination_location_id, left(coalesce(p_note,''),500), auth.uid())
  returning id into v_transfer_id;
  for v_item in select value from jsonb_array_elements(p_items) as items(value)
  loop
    begin v_qty := (v_item ->> 'quantity')::integer;
    exception when invalid_text_representation or numeric_value_out_of_range then raise exception 'Cantidad de traslado inválida'; end;
    if v_qty is null or v_qty < 1 then raise exception 'La cantidad del traslado debe ser mayor que cero'; end if;
    select * into v_product from public.products
    where store_id=v_store_id and sku=trim(v_item ->> 'sku') for share;
    if not found or v_product.status <> 'Activo' then raise exception 'Producto no encontrado o no activo'; end if;
    insert into public.store_location_transfer_items(
      store_id, transfer_id, product_id, sku, product_name, quantity, unit_cost_snapshot
    ) values (v_store_id, v_transfer_id, v_product.id, v_product.sku, v_product.name, v_qty, v_product.supplier_cost);
    v_total := v_total + v_product.supplier_cost * v_qty;
  end loop;
  update public.store_location_transfers set total_value=v_total where id=v_transfer_id;
  return v_transfer_id;
end;
$$;

create or replace function public.approve_store_location_transfer(p_transfer_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_transfer public.store_location_transfers%rowtype;
  v_item record;
  v_stock public.store_location_inventory%rowtype;
  v_new_total integer;
begin
  select * into v_transfer from public.store_location_transfers where id=p_transfer_id for update;
  if not found or not public.is_store_admin(v_transfer.store_id) then raise exception 'Solo un administrador de la tienda puede aprobar el traslado'; end if;
  if v_transfer.status <> 'requested' then raise exception 'El traslado ya fue procesado'; end if;
  for v_item in select * from public.store_location_transfer_items
    where store_id=v_transfer.store_id and transfer_id=v_transfer.id order by product_id
  loop
    perform 1 from public.products where id=v_item.product_id and store_id=v_transfer.store_id for update;
    select * into v_stock from public.store_location_inventory
    where store_id=v_transfer.store_id and location_id=v_transfer.source_location_id
      and product_id=v_item.product_id for update;
    if not found or v_stock.quantity < v_item.quantity then
      raise exception 'Existencias insuficientes para trasladar % desde la sede origen', v_item.product_name;
    end if;
    update public.store_location_inventory set quantity=quantity-v_item.quantity, updated_at=now()
    where store_id=v_transfer.store_id and location_id=v_transfer.source_location_id and product_id=v_item.product_id;
    insert into public.store_location_inventory_movements(
      store_id,location_id,product_id,sku,movement_type,quantity_change,balance_after,
      unit_cost_snapshot,reference_type,reference_id,detail,created_by
    ) values (v_transfer.store_id,v_transfer.source_location_id,v_item.product_id,v_item.sku,
      'Salida por traslado',-v_item.quantity,v_stock.quantity-v_item.quantity,v_item.unit_cost_snapshot,
      'transfer',v_transfer.id,'Traslado aprobado a otra sede',auth.uid());
    select coalesce(sum(quantity),0)::integer into v_new_total from public.store_location_inventory
    where store_id=v_transfer.store_id and product_id=v_item.product_id;
    perform set_config('app.location_stock_sync','on',true);
    update public.products set stock=v_new_total,updated_at=now()
    where id=v_item.product_id and store_id=v_transfer.store_id;
    perform set_config('app.location_stock_sync','off',true);
  end loop;
  update public.store_location_transfers set status='in_transit',approved_by=auth.uid(),approved_at=now()
  where id=v_transfer.id;
  return true;
end;
$$;

create or replace function public.receive_store_location_transfer(p_transfer_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_transfer public.store_location_transfers%rowtype;
  v_item record;
  v_balance integer;
  v_new_total integer;
begin
  select * into v_transfer from public.store_location_transfers where id=p_transfer_id for update;
  if not found or not public.is_store_staff(v_transfer.store_id) then raise exception 'No tienes acceso para recibir este traslado'; end if;
  if v_transfer.status <> 'in_transit' then raise exception 'El traslado no está en tránsito'; end if;
  for v_item in select * from public.store_location_transfer_items
    where store_id=v_transfer.store_id and transfer_id=v_transfer.id order by product_id
  loop
    perform 1 from public.products where id=v_item.product_id and store_id=v_transfer.store_id for update;
    insert into public.store_location_inventory(store_id,location_id,product_id,sku,quantity)
    values (v_transfer.store_id,v_transfer.destination_location_id,v_item.product_id,v_item.sku,0)
    on conflict (store_id,location_id,product_id) do nothing;
    update public.store_location_inventory set quantity=quantity+v_item.quantity,updated_at=now()
    where store_id=v_transfer.store_id and location_id=v_transfer.destination_location_id
      and product_id=v_item.product_id returning quantity into v_balance;
    insert into public.store_location_inventory_movements(
      store_id,location_id,product_id,sku,movement_type,quantity_change,balance_after,
      unit_cost_snapshot,reference_type,reference_id,detail,created_by
    ) values (v_transfer.store_id,v_transfer.destination_location_id,v_item.product_id,v_item.sku,
      'Entrada por traslado',v_item.quantity,v_balance,v_item.unit_cost_snapshot,
      'transfer',v_transfer.id,'Recepción de traslado desde otra sede',auth.uid());
    select coalesce(sum(quantity),0)::integer into v_new_total from public.store_location_inventory
    where store_id=v_transfer.store_id and product_id=v_item.product_id;
    perform set_config('app.location_stock_sync','on',true);
    update public.products set stock=v_new_total,updated_at=now()
    where id=v_item.product_id and store_id=v_transfer.store_id;
    perform set_config('app.location_stock_sync','off',true);
  end loop;
  update public.store_location_transfers set status='received',received_by=auth.uid(),received_at=now()
  where id=v_transfer.id;
  return true;
end;
$$;

create or replace function public.update_store_sale_fulfillment(p_sale_id uuid,p_status text)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog,public,auth,pg_temp
as $$
declare v_sale public.sales%rowtype;
begin
  if p_status not in ('listo_retiro','entregado') then raise exception 'Estado de despacho no permitido'; end if;
  select * into v_sale from public.sales where id=p_sale_id for update;
  if not found or not public.is_store_staff(v_sale.store_id) then raise exception 'No tienes acceso a esta venta'; end if;
  if v_sale.fulfillment_location_id=v_sale.location_id then raise exception 'Esta venta no tiene despacho entre sedes'; end if;
  if not (
    (v_sale.fulfillment_status='pendiente_despacho' and p_status='listo_retiro')
    or (v_sale.fulfillment_status='listo_retiro' and p_status='entregado')
  ) then raise exception 'La transición de despacho no es válida'; end if;
  update public.sales set fulfillment_status=p_status where id=v_sale.id;
  return true;
end;
$$;

create table if not exists public.store_supplier_product_mappings (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  buyer_product_id uuid not null,
  supplier_store_id uuid,
  external_supplier_id uuid references public.store_suppliers(id),
  supplier_product_sku text not null,
  fulfillment_source text not null,
  surcharge numeric(14,2) not null default 0 check (surcharge >= 0),
  active boolean not null default true,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  foreign key (store_id,buyer_product_id) references public.products(store_id,id) on delete cascade,
  foreign key (supplier_store_id,supplier_product_sku) references public.products(store_id,sku),
  check (fulfillment_source in ('parent_supplier_stock','external_supplier_stock')),
  check (
    (fulfillment_source='parent_supplier_stock' and supplier_store_id is not null and external_supplier_id is null)
    or (fulfillment_source='external_supplier_stock' and supplier_store_id is null and external_supplier_id is not null)
  ),
  unique nulls not distinct (store_id,buyer_product_id,supplier_store_id,external_supplier_id)
);

alter table public.store_supplier_product_mappings enable row level security;
revoke all on public.store_supplier_product_mappings from public,anon,authenticated;
grant select on public.store_supplier_product_mappings to authenticated;
drop policy if exists store_supplier_product_mappings_select_admin on public.store_supplier_product_mappings;
create policy store_supplier_product_mappings_select_admin on public.store_supplier_product_mappings
  for select to authenticated using ((select public.is_store_admin(store_id)));

create or replace function public.save_store_supplier_product_mapping(
  p_store_slug text,p_buyer_sku text,p_source text,p_supplier_store_id uuid,
  p_external_supplier_id uuid,p_supplier_sku text,p_surcharge numeric,p_active boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog,public,auth,pg_temp
as $$
declare v_store_id uuid; v_product_id uuid; v_mapping_id uuid;
begin
  select id into v_store_id from public.stores
  where slug=lower(trim(p_store_slug)) and public.is_store_admin(id);
  if v_store_id is null then raise exception 'Solo administradores pueden configurar orígenes externos'; end if;
  if p_source is null or p_source not in ('parent_supplier_stock','external_supplier_stock') then raise exception 'Origen de inventario no válido'; end if;
  select id into v_product_id from public.products where store_id=v_store_id and sku=trim(p_buyer_sku);
  if v_product_id is null then raise exception 'Producto local no encontrado'; end if;
  if p_source='parent_supplier_stock' then
    if p_supplier_store_id is null or p_external_supplier_id is not null or not public.can_place_order(
      (select slug from public.stores where id=p_supplier_store_id),'Mayorista',v_store_id
    ) then raise exception 'No existe un vínculo mayorista activo con el proveedor seleccionado'; end if;
  else
    if p_supplier_store_id is not null or not exists (
      select 1 from public.store_suppliers supplier
      where supplier.id=p_external_supplier_id and supplier.store_id=v_store_id and supplier.active
    ) then raise exception 'Selecciona un proveedor externo activo de esta tienda'; end if;
  end if;
  if p_surcharge is null or p_surcharge<0 then raise exception 'El recargo no puede ser negativo'; end if;
  if p_supplier_store_id is not null and not exists (
    select 1 from public.products where store_id=p_supplier_store_id and sku=trim(p_supplier_sku) and status='Activo'
  ) then raise exception 'El SKU del proveedor no existe o no está activo'; end if;
  insert into public.store_supplier_product_mappings(
    store_id,buyer_product_id,supplier_store_id,external_supplier_id,supplier_product_sku,fulfillment_source,surcharge,active,updated_by,updated_at
  ) values (v_store_id,v_product_id,p_supplier_store_id,p_external_supplier_id,trim(p_supplier_sku),p_source,p_surcharge,coalesce(p_active,true),auth.uid(),now())
  on conflict (store_id,buyer_product_id,supplier_store_id,external_supplier_id)
  do update set fulfillment_source=excluded.fulfillment_source,surcharge=excluded.surcharge,
    supplier_product_sku=excluded.supplier_product_sku,active=excluded.active,updated_by=auth.uid(),updated_at=now()
  returning id into v_mapping_id;
  return v_mapping_id;
end;
$$;

create or replace function public.record_store_credit_payment(
  p_store_slug text,p_customer_id uuid,p_amount numeric,p_method text,
  p_reference text default '',p_voucher_url text default ''
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog,public,auth,pg_temp
as $$
declare
  v_store_id uuid;
  v_customer public.customers%rowtype;
  v_status text;
  v_payment_id uuid;
  v_remaining numeric(14,2);
begin
  select id into v_store_id from public.stores
  where slug=lower(trim(p_store_slug)) and public.is_store_staff(id);
  if v_store_id is null then raise exception 'No tienes permiso para registrar abonos'; end if;
  if p_amount is null or p_amount<=0 then raise exception 'El abono debe ser mayor que cero'; end if;
  if p_method is null or p_method not in ('Efectivo','Nequi','Bancolombia','Tarjeta POS','QR','Transferencia') then
    raise exception 'Método de abono inválido';
  end if;
  if coalesce(p_voucher_url,'')<>'' and p_voucher_url !~ '^https://[^[:space:]]+$' then
    raise exception 'El voucher debe ser una URL HTTPS válida';
  end if;
  select * into v_customer from public.customers
  where id=p_customer_id and store_id=v_store_id for update;
  if not found or p_amount>v_customer.balance then raise exception 'El cliente no tiene ese saldo pendiente'; end if;
  v_status := case when p_method='Efectivo' then 'conciliado' else 'pendiente_verificacion' end;
  v_remaining := v_customer.balance;
  if v_status='conciliado' then
    v_remaining := v_customer.balance-p_amount;
    update public.customers set balance=v_remaining,updated_at=now()
    where id=p_customer_id and store_id=v_store_id;
  end if;
  insert into public.payments(
    store_id,customer_id,amount,method,remaining_balance,status,payment_reference,voucher_url,created_by
  ) values (
    v_store_id,p_customer_id,p_amount,p_method,v_remaining,v_status,
    left(coalesce(p_reference,''),160),left(coalesce(p_voucher_url,''),1000),auth.uid()
  ) returning id into v_payment_id;
  return jsonb_build_object('id',v_payment_id,'remaining_balance',v_remaining,'status',v_status);
end;
$$;

create or replace function public.set_store_payment_status(p_payment_id uuid,p_status text)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog,public,auth,pg_temp
as $$
declare
  v_payment public.payments%rowtype;
  v_sale public.sales%rowtype;
  v_amount_paid numeric(14,2);
begin
  if p_status is null or p_status not in ('conciliado','anulado') then raise exception 'Estado de conciliación no permitido'; end if;
  select * into v_payment from public.payments where id=p_payment_id for update;
  if not found or not public.is_store_admin(v_payment.store_id) then
    raise exception 'Solo un administrador de la tienda puede conciliar pagos';
  end if;
  if v_payment.status <> 'pendiente_verificacion' then raise exception 'El pago ya fue conciliado o anulado'; end if;
  update public.payments set status=p_status where id=v_payment.id;
  if v_payment.customer_id is not null and v_payment.sale_id is null and p_status='conciliado' then
    update public.customers set balance=greatest(0,balance-v_payment.amount),updated_at=now()
    where id=v_payment.customer_id and store_id=v_payment.store_id;
    update public.payments set remaining_balance=(
      select customer.balance from public.customers customer
      where customer.id=v_payment.customer_id and customer.store_id=v_payment.store_id
    ) where id=v_payment.id;
  end if;
  if v_payment.sale_id is not null then
    select * into v_sale from public.sales where id=v_payment.sale_id and store_id=v_payment.store_id for update;
    if v_payment.method='Crédito' and p_status='conciliado' and v_payment.customer_id is not null then
      update public.customers set balance=greatest(0,balance-v_payment.amount),updated_at=now()
      where id=v_payment.customer_id and store_id=v_payment.store_id;
    end if;
    select coalesce(sum(payment.amount),0) into v_amount_paid from public.payments payment
    where payment.sale_id=v_payment.sale_id and payment.store_id=v_payment.store_id
      and payment.status='conciliado';
    if p_status='conciliado' and v_amount_paid>=v_sale.total then
      update public.sales set payment_status='Pagado' where id=v_sale.id;
    elsif p_status='anulado' and v_sale.payment_status<>'Pendiente' then
      update public.sales set payment_status='Pendiente' where id=v_sale.id;
    end if;
  end if;
  return true;
end;
$$;

revoke insert,update,delete on public.payments from public,anon,authenticated;
grant select on public.payments to authenticated;

create table if not exists public.store_upcoming_items (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 160),
  brand text not null default '',
  category text not null default '',
  media_type text not null default 'image',
  media_url text not null default '',
  poster_url text not null default '',
  expected_date date,
  destination_location_id uuid,
  active boolean not null default true,
  show_in_storefront boolean not null default false,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (store_id,destination_location_id) references public.store_pickup_points(store_id,id),
  check (media_type in ('image','video')),
  check (media_url='' or media_url ~ '^https://[^[:space:]]+$'),
  check (poster_url='' or poster_url ~ '^https://[^[:space:]]+$')
);
alter table public.store_upcoming_items add column if not exists poster_url text not null default '';

alter table public.store_purchases add column if not exists location_id uuid;
update public.store_purchases purchase
set location_id = public.ensure_store_default_location(purchase.store_id)
where purchase.location_id is null;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'store_purchases_store_location_fk'
      and conrelid = 'public.store_purchases'::regclass
  ) then
    alter table public.store_purchases add constraint store_purchases_store_location_fk
      foreign key (store_id, location_id) references public.store_pickup_points(store_id, id);
  end if;
end
$$;
alter table public.store_purchases alter column location_id set not null;

drop function if exists public.record_store_purchase(text,text,integer,integer,numeric,boolean,boolean,boolean,uuid,text,text);
create or replace function public.record_store_purchase(
  p_store_slug text,
  p_sku text,
  p_pack_count integer,
  p_units_per_pack integer,
  p_total_cost numeric,
  p_affect_stock boolean,
  p_record_expense boolean,
  p_cash_outflow boolean,
  p_cash_session_id uuid,
  p_supplier text,
  p_payment_method text,
  p_location_id uuid
)
returns public.store_purchases
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_product public.products%rowtype;
  v_purchase public.store_purchases;
  v_units integer;
  v_unit_cost numeric(14,4);
  v_expense_id uuid;
  v_pack_label text;
  v_session public.cash_sessions%rowtype;
  v_location_balance integer;
  v_aggregate_stock integer;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug)) and public.is_store_admin(store.id)
  for update;
  if v_store_id is null then raise exception 'Solo propietarios o administradores pueden registrar compras'; end if;
  if p_pack_count is null or p_pack_count < 1 or p_pack_count > 10000
     or p_units_per_pack is null or p_units_per_pack not in (1, 10, 15, 100)
     or p_total_cost is null or p_total_cost < 0
     or p_affect_stock is null or p_record_expense is null or p_cash_outflow is null then
    raise exception 'Los datos del lote de compra no son válidos';
  end if;
  if p_payment_method is null or p_payment_method not in ('Efectivo', 'Nequi', 'Bancolombia', 'Transferencia') then
    raise exception 'El método de pago de la compra no es válido';
  end if;
  if p_cash_outflow and p_payment_method <> 'Efectivo' then
    raise exception 'La salida de caja solo corresponde a pagos en efectivo';
  end if;
  if p_record_expense and p_payment_method = 'Efectivo' and not p_cash_outflow then
    raise exception 'Registra la salida de caja para contabilizar una compra pagada en efectivo';
  end if;
  if p_cash_outflow and (not p_record_expense or p_cash_session_id is null) then
    raise exception 'La salida de caja requiere registrar el gasto y seleccionar una caja abierta';
  end if;
  if not exists (
    select 1 from public.store_pickup_points point
    where point.id = p_location_id and point.store_id = v_store_id and point.active
  ) then raise exception 'Selecciona una sede activa para ingresar la compra'; end if;

  v_units := p_pack_count * p_units_per_pack;
  if v_units > 1000000 then raise exception 'El lote supera el máximo de unidades permitido'; end if;
  v_pack_label := case p_units_per_pack
    when 1 then 'Unidad'
    else 'Caja × ' || p_units_per_pack::text
  end;
  select * into v_product from public.products product
  where product.store_id = v_store_id and product.sku = trim(p_sku)
  for update;
  if v_product.id is null then raise exception 'Producto no encontrado en esta tienda'; end if;
  v_unit_cost := case when v_units > 0 then round(p_total_cost / v_units, 4) else 0 end;

  if p_cash_outflow then
    select * into v_session from public.cash_sessions session
    where session.id = p_cash_session_id and session.store_id = v_store_id
      and session.location_id = p_location_id and session.status = 'open'
    for update;
    if v_session.id is null then raise exception 'La sesión de caja de la sede seleccionada no está abierta'; end if;
  end if;

  insert into public.store_purchases (
    store_id, product_id, location_id, sku, product_name, supplier, pack_label, pack_count,
    units_per_pack, received_units, purchase_total, unit_cost_calculated, payment_method,
    inventory_impact, cash_session_id, recorded_by
  ) values (
    v_store_id, v_product.id, p_location_id, v_product.sku, v_product.name,
    left(trim(coalesce(p_supplier, '')), 120), v_pack_label, p_pack_count,
    p_units_per_pack, v_units, p_total_cost, v_unit_cost, p_payment_method, p_affect_stock,
    case when p_cash_outflow then p_cash_session_id else null end, auth.uid()
  ) returning * into v_purchase;

  if p_affect_stock then
    insert into public.store_location_inventory as current_stock(store_id, location_id, product_id, sku, quantity)
    values (v_store_id, p_location_id, v_product.id, v_product.sku, v_units)
    on conflict (store_id, location_id, product_id)
    do update set quantity = current_stock.quantity + excluded.quantity,
      sku = excluded.sku, updated_at = now()
    returning quantity into v_location_balance;
    insert into public.store_location_inventory_movements(
      store_id, location_id, product_id, sku, movement_type, quantity_change, balance_after,
      unit_cost_snapshot, reference_type, reference_id, detail, created_by
    ) values (
      v_store_id, p_location_id, v_product.id, v_product.sku, 'Compra / ingreso',
      v_units, v_location_balance, v_unit_cost, 'purchase', v_purchase.id,
      v_pack_label || ' × ' || p_pack_count::text, auth.uid()
    );
    select coalesce(sum(stock.quantity), 0)::integer into v_aggregate_stock
    from public.store_location_inventory stock
    where stock.store_id = v_store_id and stock.product_id = v_product.id;
    perform set_config('app.location_stock_sync', 'on', true);
    update public.products
    set stock = v_aggregate_stock, supplier_cost = v_unit_cost,
        status = case when status = 'Agotado' then 'Activo' else status end,
        updated_at = now()
    where id = v_product.id and store_id = v_store_id;
    perform set_config('app.location_stock_sync', 'off', true);
    insert into public.inventory_movements (
      store_id, product_id, sku, product_name, movement_type,
      quantity_change, balance_after, detail, created_by
    ) values (
      v_store_id, v_product.id, v_product.sku, v_product.name, 'Compra / ingreso',
      v_units, v_aggregate_stock,
      v_pack_label || ' × ' || p_pack_count::text || ' · costo/unidad ' || v_unit_cost::text,
      auth.uid()
    );
  end if;

  if p_record_expense then
    insert into public.store_expenses (
      store_id, category, amount, expense_date, payment_method, vendor, note,
      created_by, cash_session_id, purchase_id
    ) values (
      v_store_id, 'mercancia', p_total_cost, current_date, p_payment_method,
      left(trim(coalesce(p_supplier, '')), 120),
      'Compra ' || v_pack_label || ' × ' || p_pack_count::text || ' · ' || v_product.name,
      auth.uid(), case when p_cash_outflow then p_cash_session_id else null end, v_purchase.id
    ) returning id into v_expense_id;
    update public.store_purchases set expense_id = v_expense_id
    where id = v_purchase.id and store_id = v_store_id
    returning * into v_purchase;
  end if;
  return v_purchase;
end;
$$;

create function public.record_store_purchase(
  p_store_slug text,
  p_sku text,
  p_pack_count integer,
  p_units_per_pack integer,
  p_total_cost numeric,
  p_affect_stock boolean,
  p_record_expense boolean,
  p_cash_outflow boolean,
  p_cash_session_id uuid default null,
  p_supplier text default '',
  p_payment_method text default 'Transferencia'
)
returns public.store_purchases
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_location_id uuid;
begin
  select public.ensure_store_default_location(store.id) into v_location_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug)) and public.is_store_admin(store.id);
  if v_location_id is null then raise exception 'Solo administradores pueden registrar compras'; end if;
  return public.record_store_purchase(
    p_store_slug, p_sku, p_pack_count, p_units_per_pack, p_total_cost,
    p_affect_stock, p_record_expense, p_cash_outflow, p_cash_session_id,
    p_supplier, p_payment_method, v_location_id
  );
end;
$$;

revoke all on function public.record_store_purchase(text,text,integer,integer,numeric,boolean,boolean,boolean,uuid,text,text,uuid) from public, anon;
revoke all on function public.record_store_purchase(text,text,integer,integer,numeric,boolean,boolean,boolean,uuid,text,text) from public, anon;
grant execute on function public.record_store_purchase(text,text,integer,integer,numeric,boolean,boolean,boolean,uuid,text,text,uuid) to authenticated;
grant execute on function public.record_store_purchase(text,text,integer,integer,numeric,boolean,boolean,boolean,uuid,text,text) to authenticated;
alter table public.store_upcoming_items enable row level security;
revoke all on public.store_upcoming_items from public,anon,authenticated;
grant select on public.store_upcoming_items to authenticated;
drop policy if exists store_upcoming_items_select_admin on public.store_upcoming_items;
create policy store_upcoming_items_select_admin on public.store_upcoming_items
  for select to authenticated using ((select public.is_store_admin(store_id)));

create or replace function public.get_store_upcoming_items(p_store_slug text)
returns setof public.store_upcoming_items
language plpgsql stable security definer
set search_path = pg_catalog,public,auth,pg_temp
as $$
declare v_store_id uuid;
begin
  select id into v_store_id from public.stores
  where slug=lower(trim(p_store_slug)) and public.is_store_admin(id);
  if v_store_id is null then raise exception 'No tienes permiso para ver próximos ingresos'; end if;
  return query select * from public.store_upcoming_items
  where store_id=v_store_id order by expected_date nulls last,created_at desc;
end;
$$;

create or replace function public.get_public_upcoming_items(p_store_slug text)
returns table (name text,brand text,category text,media_type text,media_url text,poster_url text,expected_date date,location_label text)
language sql stable security definer
set search_path = pg_catalog,public,pg_temp
as $$
  select item.name,item.brand,item.category,item.media_type,item.media_url,item.poster_url,item.expected_date,coalesce(point.label,'')
  from public.store_upcoming_items item
  join public.stores store on store.id=item.store_id
  left join public.store_pickup_points point on point.store_id=item.store_id and point.id=item.destination_location_id
  where store.slug=lower(trim(p_store_slug)) and store.active and store.catalog_public_published
    and store.ecosystem_status='active' and (store.active_until is null or store.active_until>=now())
    and item.active and item.show_in_storefront
  order by item.expected_date nulls last,item.created_at desc;
$$;

create or replace function public.save_store_upcoming_item(
  p_store_slug text,p_id uuid,p_name text,p_brand text,p_category text,
  p_media_type text,p_media_url text,p_poster_url text,p_expected_date date,p_destination_location_id uuid,
  p_active boolean,p_show_in_storefront boolean
)
returns uuid
language plpgsql volatile security definer
set search_path = pg_catalog,public,auth,pg_temp
as $$
declare v_store_id uuid; v_id uuid;
begin
  select id into v_store_id from public.stores
  where slug=lower(trim(p_store_slug)) and public.is_store_admin(id);
  if v_store_id is null then raise exception 'Solo administradores pueden gestionar próximos ingresos'; end if;
  if p_media_type is null or p_media_type not in ('image','video') then raise exception 'Tipo de media inválido'; end if;
  if coalesce(p_media_url,'')<>'' and p_media_url !~ '^https://[^[:space:]]+$' then raise exception 'Media debe usar HTTPS'; end if;
  if coalesce(p_poster_url,'')<>'' and p_poster_url !~ '^https://[^[:space:]]+$' then raise exception 'Poster debe usar HTTPS'; end if;
  if p_destination_location_id is not null and not exists (
    select 1 from public.store_pickup_points where id=p_destination_location_id and store_id=v_store_id and active
  ) then raise exception 'La sede destino no existe o está inactiva'; end if;
  if p_id is null then
    insert into public.store_upcoming_items(
      store_id,name,brand,category,media_type,media_url,poster_url,expected_date,destination_location_id,active,show_in_storefront,created_by
    ) values (
      v_store_id,trim(p_name),coalesce(p_brand,''),coalesce(p_category,''),p_media_type,coalesce(p_media_url,''),
      coalesce(p_poster_url,''),p_expected_date,p_destination_location_id,coalesce(p_active,true),coalesce(p_show_in_storefront,false),auth.uid()
    ) returning id into v_id;
  else
    update public.store_upcoming_items set name=trim(p_name),brand=coalesce(p_brand,''),category=coalesce(p_category,''),
      media_type=p_media_type,media_url=coalesce(p_media_url,''),poster_url=coalesce(p_poster_url,''),expected_date=p_expected_date,
      destination_location_id=p_destination_location_id,active=coalesce(p_active,true),
      show_in_storefront=coalesce(p_show_in_storefront,false),updated_at=now()
    where id=p_id and store_id=v_store_id returning id into v_id;
    if v_id is null then raise exception 'Próximo ingreso no encontrado'; end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.delete_store_upcoming_item(p_store_slug text,p_id uuid)
returns boolean
language plpgsql volatile security definer
set search_path = pg_catalog,public,auth,pg_temp
as $$
declare v_store_id uuid;
begin
  select id into v_store_id from public.stores where slug=lower(trim(p_store_slug)) and public.is_store_admin(id);
  if v_store_id is null then raise exception 'Solo administradores pueden borrar próximos ingresos'; end if;
  delete from public.store_upcoming_items where id=p_id and store_id=v_store_id;
  return found;
end;
$$;

revoke all on function public.request_store_location_transfer(text,uuid,uuid,jsonb,text) from public,anon;
revoke all on function public.approve_store_location_transfer(uuid) from public,anon;
revoke all on function public.receive_store_location_transfer(uuid) from public,anon;
revoke all on function public.update_store_sale_fulfillment(uuid,text) from public,anon;
revoke all on function public.save_store_supplier_product_mapping(text,text,text,uuid,uuid,text,numeric,boolean) from public,anon;
revoke all on function public.record_store_credit_payment(text,uuid,numeric,text,text,text) from public,anon;
revoke all on function public.set_store_payment_status(uuid,text) from public,anon;
revoke all on function public.get_store_upcoming_items(text) from public,anon;
revoke all on function public.get_public_upcoming_items(text) from public;
revoke all on function public.save_store_upcoming_item(text,uuid,text,text,text,text,text,text,date,uuid,boolean,boolean) from public,anon;
revoke all on function public.delete_store_upcoming_item(text,uuid) from public,anon;
grant execute on function public.request_store_location_transfer(text,uuid,uuid,jsonb,text) to authenticated;
grant execute on function public.approve_store_location_transfer(uuid) to authenticated;
grant execute on function public.receive_store_location_transfer(uuid) to authenticated;
grant execute on function public.update_store_sale_fulfillment(uuid,text) to authenticated;
grant execute on function public.save_store_supplier_product_mapping(text,text,text,uuid,uuid,text,numeric,boolean) to authenticated;
grant execute on function public.record_store_credit_payment(text,uuid,numeric,text,text,text) to authenticated;
grant execute on function public.set_store_payment_status(uuid,text) to authenticated;
grant execute on function public.get_store_upcoming_items(text) to authenticated;
grant execute on function public.get_public_upcoming_items(text) to anon,authenticated;
grant execute on function public.save_store_upcoming_item(text,uuid,text,text,text,text,text,text,date,uuid,boolean,boolean) to authenticated;
grant execute on function public.delete_store_upcoming_item(text,uuid) to authenticated;

notify pgrst, 'reload schema';
