create table if not exists public.store_purchase_receipts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  location_id uuid not null,
  supplier text not null default '',
  payment_method text not null default 'Transferencia',
  idempotency_key text not null default '',
  recorded_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (store_id,id),
  foreign key (store_id,location_id) references public.store_pickup_points(store_id,id)
);

create unique index if not exists store_purchase_receipts_idempotency_uidx
  on public.store_purchase_receipts(store_id,idempotency_key)
  where idempotency_key <> '';

create table if not exists public.store_purchase_receipt_items (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null,
  store_id uuid not null,
  product_id uuid not null,
  sku text not null,
  pack_count integer not null check (pack_count >= 0),
  units_per_pack integer not null check (units_per_pack in (1,10,15,100)),
  received_units integer not null check (received_units > 0),
  purchase_total numeric(14,2) not null check (purchase_total >= 0),
  lot_code text not null default '',
  created_at timestamptz not null default now(),
  foreign key (store_id,receipt_id) references public.store_purchase_receipts(store_id,id) on delete cascade,
  foreign key (store_id,product_id) references public.products(store_id,id)
);

create table if not exists public.store_purchase_received_serials (
  store_id uuid not null references public.stores(id) on delete cascade,
  product_id uuid not null,
  serial text not null,
  receipt_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (store_id,serial),
  foreign key (store_id,product_id) references public.products(store_id,id),
  foreign key (store_id,receipt_id) references public.store_purchase_receipts(store_id,id) on delete cascade
);

create table if not exists public.store_purchase_received_lots (
  store_id uuid not null references public.stores(id) on delete cascade,
  product_id uuid not null,
  lot text not null,
  receipt_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (store_id,product_id,lot),
  foreign key (store_id,product_id) references public.products(store_id,id),
  foreign key (store_id,receipt_id) references public.store_purchase_receipts(store_id,id) on delete cascade
);

alter table public.store_purchase_receipts enable row level security;
alter table public.store_purchase_receipt_items enable row level security;
alter table public.store_purchase_received_serials enable row level security;
alter table public.store_purchase_received_lots enable row level security;

revoke all on public.store_purchase_receipts,
  public.store_purchase_receipt_items,
  public.store_purchase_received_serials,
  public.store_purchase_received_lots
from anon, authenticated;

drop policy if exists "purchase_receipts_admin_select" on public.store_purchase_receipts;
create policy "purchase_receipts_admin_select"
on public.store_purchase_receipts for select to authenticated
using (public.is_store_admin(store_id));

drop policy if exists "purchase_receipt_items_admin_select" on public.store_purchase_receipt_items;
create policy "purchase_receipt_items_admin_select"
on public.store_purchase_receipt_items for select to authenticated
using (public.is_store_admin(store_id));

drop policy if exists "purchase_received_serials_admin_select" on public.store_purchase_received_serials;
create policy "purchase_received_serials_admin_select"
on public.store_purchase_received_serials for select to authenticated
using (public.is_store_admin(store_id));

drop policy if exists "purchase_received_lots_admin_select" on public.store_purchase_received_lots;
create policy "purchase_received_lots_admin_select"
on public.store_purchase_received_lots for select to authenticated
using (public.is_store_admin(store_id));

create or replace function public.record_store_purchase_batch(
  p_store_slug text,
  p_location_id uuid,
  p_items jsonb,
  p_supplier text default '',
  p_payment_method text default 'Transferencia',
  p_affect_stock boolean default true,
  p_record_expense boolean default false,
  p_cash_outflow boolean default false,
  p_cash_session_id uuid default null,
  p_idempotency_key text default ''
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_store_id uuid;
  v_receipt public.store_purchase_receipts%rowtype;
  v_item jsonb;
  v_sku text;
  v_product public.products%rowtype;
  v_pack_count integer;
  v_units_per_pack integer;
  v_received_units integer;
  v_total_cost numeric;
  v_lot_code text;
  v_serial text;
  v_serials text[];
  v_purchase public.store_purchases%rowtype;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and public.is_store_admin(store.id)
  for update;
  if v_store_id is null then raise exception 'Solo administradores pueden registrar recepciones'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) < 1 then
    raise exception 'Agrega al menos un producto a la recepción';
  end if;
  if not exists (
    select 1 from public.store_pickup_points point
    where point.store_id = v_store_id and point.id = p_location_id and point.active
  ) then raise exception 'Selecciona una sede activa'; end if;

  if coalesce(trim(p_idempotency_key),'') <> '' then
    select * into v_receipt
    from public.store_purchase_receipts receipt
    where receipt.store_id = v_store_id
      and receipt.idempotency_key = trim(p_idempotency_key);
    if v_receipt.id is not null then
      return jsonb_build_object('receipt_id',v_receipt.id,'duplicate',true);
    end if;
  end if;

  insert into public.store_purchase_receipts(
    store_id,location_id,supplier,payment_method,idempotency_key,recorded_by
  ) values (
    v_store_id,p_location_id,left(trim(coalesce(p_supplier,'')),120),
    p_payment_method,coalesce(trim(p_idempotency_key),''),auth.uid()
  ) returning * into v_receipt;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_sku := left(trim(coalesce(v_item->>'sku','')),80);
    v_pack_count := nullif(v_item->>'pack_count','')::integer;
    v_units_per_pack := nullif(v_item->>'units_per_pack','')::integer;
    v_total_cost := coalesce(nullif(v_item->>'purchase_total','')::numeric,0);
    v_lot_code := left(trim(coalesce(v_item->>'lot_code','')),120);
    v_serials := coalesce(
      array(select trim(value) from jsonb_array_elements_text(coalesce(v_item->'serials','[]'::jsonb)) value
            where trim(value) <> ''),
      '{}'::text[]
    );
    if v_sku = '' then raise exception 'Falta el SKU de un producto'; end if;
    if v_pack_count is null or v_pack_count < 1
       or v_units_per_pack is null or v_units_per_pack not in (1,10,15,100) then
      raise exception 'Presentación/cantidad inválida para %',v_sku;
    end if;
    v_received_units := v_pack_count * v_units_per_pack;
    if v_received_units < 1 then raise exception 'La recepción de % debe incluir unidades',v_sku; end if;
    select * into v_product from public.products
    where store_id=v_store_id and sku=v_sku for update;
    if v_product.id is null then raise exception 'Producto no encontrado: %',v_sku; end if;

    if cardinality(v_serials) > 0 then
      foreach v_serial in array v_serials loop
        if exists (
          select 1 from public.store_purchase_received_serials
          where store_id=v_store_id and serial=v_serial
        ) then raise exception 'Serial/IMEI duplicado: %',v_serial; end if;
      end loop;
    end if;
    if v_lot_code <> '' and exists (
      select 1 from public.store_purchase_received_lots
      where store_id=v_store_id and product_id=v_product.id and lot=v_lot_code
    ) then raise exception 'Lote duplicado para %: %',v_sku,v_lot_code; end if;

    v_purchase := public.record_store_purchase(
      p_store_slug,v_sku,
      v_pack_count,v_units_per_pack,v_total_cost,
      p_affect_stock,p_record_expense,p_cash_outflow,p_cash_session_id,
      p_supplier,p_payment_method,p_location_id
    );

    insert into public.store_purchase_receipt_items(
      receipt_id,store_id,product_id,sku,pack_count,units_per_pack,
      received_units,purchase_total,lot_code
    ) values (
      v_receipt.id,v_store_id,v_product.id,v_sku,v_pack_count,v_units_per_pack,
      v_received_units,v_total_cost,v_lot_code
    );

    foreach v_serial in array v_serials loop
      insert into public.store_purchase_received_serials(store_id,product_id,serial,receipt_id)
      values(v_store_id,v_product.id,v_serial,v_receipt.id);
    end loop;
    if v_lot_code <> '' then
      insert into public.store_purchase_received_lots(store_id,product_id,lot,receipt_id)
      values(v_store_id,v_product.id,v_lot_code,v_receipt.id);
    end if;
  end loop;

  return jsonb_build_object('receipt_id',v_receipt.id,'duplicate',false);
end;
$$;

revoke all on function public.record_store_purchase_batch(text,uuid,jsonb,text,text,boolean,boolean,boolean,uuid,text) from public,anon;
grant execute on function public.record_store_purchase_batch(text,uuid,jsonb,text,text,boolean,boolean,boolean,uuid,text) to authenticated;

notify pgrst, 'reload schema';
