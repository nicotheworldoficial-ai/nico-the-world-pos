create unique index if not exists store_quotes_store_id_id_uidx
  on public.store_quotes(store_id, id);

create unique index if not exists store_supplier_product_mappings_store_id_id_uidx
  on public.store_supplier_product_mappings(store_id, id);

create table if not exists public.store_supplier_quote_snapshots (
  store_id uuid not null references public.stores(id) on delete cascade,
  quote_id uuid not null,
  mapping_id uuid not null,
  buyer_product_id uuid not null,
  supplier_store_id uuid not null references public.stores(id),
  supplier_sku text not null,
  supplier_store_name_snapshot text not null,
  supplier_product_name_snapshot text not null,
  supplier_stock_snapshot integer not null check (supplier_stock_snapshot >= 0),
  supplier_unit_cost_snapshot numeric(14,2) not null check (supplier_unit_cost_snapshot >= 0),
  surcharge_per_unit numeric(14,2) not null check (surcharge_per_unit >= 0),
  surcharge_total numeric(14,2) not null check (surcharge_total >= 0),
  gross_profit_snapshot numeric(14,2) not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (store_id, quote_id),
  foreign key (store_id, quote_id)
    references public.store_quotes(store_id, id) on delete cascade,
  foreign key (store_id, mapping_id)
    references public.store_supplier_product_mappings(store_id, id),
  foreign key (store_id, buyer_product_id)
    references public.products(store_id, id)
);

alter table public.store_supplier_quote_snapshots enable row level security;
revoke all on public.store_supplier_quote_snapshots from public, anon, authenticated;
grant select on public.store_supplier_quote_snapshots to authenticated;
drop policy if exists store_supplier_quote_snapshots_select_admin
  on public.store_supplier_quote_snapshots;
create policy store_supplier_quote_snapshots_select_admin
  on public.store_supplier_quote_snapshots
  for select to authenticated
  using ((select public.is_store_admin(store_id)));

create or replace function public.create_store_supplier_quote(
  p_store_slug text,
  p_mapping_id uuid,
  p_quantity integer,
  p_sale_type text,
  p_variant text default 'Estándar',
  p_customer_name text default '',
  p_customer_phone text default ''
)
returns table (
  quote_id uuid,
  quote_number text,
  total numeric,
  quote_items jsonb,
  notes text
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store public.stores%rowtype;
  v_buyer_product public.products%rowtype;
  v_supplier_product public.products%rowtype;
  v_supplier_store public.stores%rowtype;
  v_mapping public.store_supplier_product_mappings%rowtype;
  v_quote_id uuid := gen_random_uuid();
  v_quote_number text;
  v_variant text := left(trim(coalesce(p_variant, 'Estándar')), 100);
  v_customer_name text := nullif(left(trim(coalesce(p_customer_name, '')), 100), '');
  v_customer_phone text := regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_reference_price numeric(14,2);
  v_unit_cost numeric(14,2);
  v_surcharge numeric(14,2);
  v_unit_price numeric(14,2);
  v_total numeric(14,2);
  v_note text;
  v_expires_at timestamptz := now() + interval '24 hours';
  v_modes jsonb;
  v_public_items jsonb;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_store_slug is null or char_length(trim(p_store_slug)) > 80 then
    raise exception 'Tienda no válida';
  end if;
  if p_mapping_id is null or p_quantity is null or p_quantity not between 1 and 500 then
    raise exception 'Selecciona un mapeo y una cantidad válida (1–500)';
  end if;
  if p_sale_type is null or p_sale_type not in ('Detal', 'Mayorista') then
    raise exception 'Tipo de cotización no válido';
  end if;

  select store.* into v_store
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until >= now())
    and public.is_store_admin(store.id);
  if not found then raise exception 'Solo propietarios y administradores pueden crear estas cotizaciones'; end if;
  if p_sale_type = 'Detal' and not v_store.allow_retail_sales then
    raise exception 'Esta tienda no tiene activa la venta al detal';
  end if;
  if p_sale_type = 'Mayorista' and not v_store.allow_wholesale_boxes then
    raise exception 'Esta tienda no tiene activa la venta mayorista';
  end if;
  if (v_customer_name is null) <> (v_customer_phone = '') then
    raise exception 'Completa nombre y teléfono para asociar la cotización';
  end if;
  if v_customer_phone <> '' and char_length(v_customer_phone) not between 7 and 15 then
    raise exception 'El teléfono no tiene un formato válido';
  end if;

  select mapping.* into v_mapping
  from public.store_supplier_product_mappings mapping
  where mapping.id = p_mapping_id
    and mapping.store_id = v_store.id
    and mapping.active
    and mapping.fulfillment_source = 'parent_supplier_stock'
  for share;
  if not found then raise exception 'El mapeo no está activo o no usa un proveedor vinculado'; end if;

  select product.* into v_buyer_product
  from public.products product
  where product.id = v_mapping.buyer_product_id
    and product.store_id = v_store.id
    and product.status = 'Activo'
  for share;
  if not found then raise exception 'El producto de la tienda no está activo'; end if;

  select store.* into v_supplier_store
  from public.stores store
  where store.id = v_mapping.supplier_store_id
    and store.active
    and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until >= now())
    and public.can_place_order(store.slug, 'Mayorista', v_store.id);
  if not found then raise exception 'La relación con el proveedor ya no está activa'; end if;

  select product.* into v_supplier_product
  from public.products product
  where product.store_id = v_supplier_store.id
    and product.sku = v_mapping.supplier_product_sku
    and product.status = 'Activo'
    and product.stock >= p_quantity
  for share;
  if not found then raise exception 'El proveedor no tiene existencias suficientes para esta cotización'; end if;

  if coalesce(trim(v_buyer_product.variants), '') = '' then
    if v_variant <> 'Estándar' then raise exception 'La variante del producto local no existe'; end if;
  elsif not exists (
    select 1 from unnest(string_to_array(v_buyer_product.variants, ',')) available(value)
    where trim(available.value) = v_variant
  ) then
    raise exception 'La variante del producto local no existe';
  end if;
  if coalesce(trim(v_supplier_product.variants), '') = '' then
    if v_variant <> 'Estándar' then raise exception 'La variante del proveedor no existe'; end if;
  elsif not exists (
    select 1 from unnest(string_to_array(v_supplier_product.variants, ',')) available(value)
    where trim(available.value) = v_variant
  ) then
    raise exception 'La variante del proveedor no existe';
  end if;

  v_unit_cost := v_supplier_product.wholesale_price;
  v_surcharge := v_mapping.surcharge;
  if v_unit_cost is null or v_unit_cost <= 0 or v_surcharge is null or v_surcharge < 0 then
    raise exception 'El proveedor debe tener un precio mayorista y recargo válidos';
  end if;
  v_reference_price := case when p_sale_type = 'Mayorista'
    then v_buyer_product.wholesale_price else v_buyer_product.retail_price end;
  if v_reference_price is null or v_reference_price < 0 then
    raise exception 'El producto local no tiene un precio configurado';
  end if;

  v_unit_price := greatest(v_reference_price, v_unit_cost + v_surcharge);
  v_total := v_unit_price * p_quantity;
  v_quote_number := 'COT-P-' || to_char(now(), 'YYMMDD') || '-'
    || upper(substr(replace(v_quote_id::text, '-', ''), 1, 6));
  v_note := 'Cotización de abastecimiento válida hasta '
    || to_char(v_expires_at at time zone 'America/Bogota', 'DD/MM/YYYY HH24:MI')
    || ' (hora Colombia); sujeta a confirmación, sin reserva de existencias.';
  v_modes := jsonb_build_object(
    'allow_retail_sales', v_store.allow_retail_sales,
    'allow_wholesale_boxes', v_store.allow_wholesale_boxes,
    'show_wholesale_in_storefront', v_store.show_wholesale_in_storefront
  );
  v_public_items := jsonb_build_array(jsonb_build_object(
    'sku', v_buyer_product.sku,
    'name', v_buyer_product.name,
    'variant', v_variant,
    'quantity', p_quantity,
    'pack_count', p_quantity,
    'units_per_pack', 1,
    'pack_label', 'Unidad',
    'unit_price', v_unit_price,
    'regular_unit_price', v_reference_price,
    'fulfillment_source', 'parent_supplier_stock',
    'availability_note', v_note,
    'discount_amount', 0,
    'line_total', v_total,
    'subtotal', v_total
  ));

  insert into public.store_quotes (
    id, store_id, customer_name, customer_phone, quote_number,
    sale_type, quote_items, total, notes, store_sales_mode_snapshot
  ) values (
    v_quote_id, v_store.id, coalesce(v_customer_name, ''), v_customer_phone,
    v_quote_number, p_sale_type, v_public_items, v_total, v_note, v_modes
  );
  insert into public.store_supplier_quote_snapshots (
    store_id, quote_id, mapping_id, buyer_product_id, supplier_store_id,
    supplier_sku, supplier_store_name_snapshot, supplier_product_name_snapshot,
    supplier_stock_snapshot, supplier_unit_cost_snapshot, surcharge_per_unit,
    surcharge_total, gross_profit_snapshot, expires_at
  ) values (
    v_store.id, v_quote_id, v_mapping.id, v_buyer_product.id, v_supplier_store.id,
    v_supplier_product.sku, v_supplier_store.name, v_supplier_product.name,
    v_supplier_product.stock, v_unit_cost, v_surcharge, v_surcharge * p_quantity,
    (v_unit_price - v_unit_cost - v_surcharge) * p_quantity, v_expires_at
  );

  return query select v_quote_id, v_quote_number, v_total, v_public_items, v_note;
end;
$$;

revoke all on function public.create_store_supplier_quote(text,uuid,integer,text,text,text,text)
  from public, anon, authenticated;
grant execute on function public.create_store_supplier_quote(text,uuid,integer,text,text,text,text)
  to authenticated;

notify pgrst, 'reload schema';
