alter table public.stores
  add column if not exists allow_retail_sales boolean not null default true,
  add column if not exists allow_wholesale_boxes boolean not null default true,
  add column if not exists show_wholesale_in_storefront boolean not null default true;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'stores_commercial_mode_enabled'
      and conrelid = 'public.stores'::regclass
  ) then
    alter table public.stores add constraint stores_commercial_mode_enabled
      check (allow_retail_sales or allow_wholesale_boxes);
  end if;
end
$$;

alter table public.products
  add column if not exists case_price_10 numeric(14,2) not null default 0 check (case_price_10 >= 0),
  add column if not exists case_price_15 numeric(14,2) not null default 0 check (case_price_15 >= 0),
  add column if not exists case_price_100 numeric(14,2) not null default 0 check (case_price_100 >= 0);

alter table public.store_promotions
  add column if not exists promo_tag text not null default '',
  add column if not exists promo_variant text not null default '';

alter table public.sale_items
  add column if not exists store_sales_mode_snapshot jsonb not null default '{}'::jsonb,
  add column if not exists fulfillment_source text not null default 'own_stock',
  add column if not exists pack_label text not null default 'Unidad',
  add column if not exists units_per_pack integer not null default 1,
  add column if not exists promo_tag text not null default '',
  add column if not exists unit_cost_snapshot numeric(14,2) not null default 0,
  add column if not exists surcharge_applied numeric(14,2) not null default 0,
  add column if not exists discount_amount numeric(14,2) not null default 0,
  add column if not exists line_total numeric(14,2) not null default 0,
  add column if not exists gross_profit_snapshot numeric(14,2) not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'sale_items_fulfillment_source_valid'
      and conrelid = 'public.sale_items'::regclass
  ) then
    alter table public.sale_items add constraint sale_items_fulfillment_source_valid
      check (fulfillment_source in ('own_stock', 'parent_supplier_stock', 'external_supplier_stock'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'sale_items_pack_size_valid'
      and conrelid = 'public.sale_items'::regclass
  ) then
    alter table public.sale_items add constraint sale_items_pack_size_valid
      check (units_per_pack in (1, 10, 15, 100));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'sale_items_snapshot_amounts_nonnegative'
      and conrelid = 'public.sale_items'::regclass
  ) then
    alter table public.sale_items add constraint sale_items_snapshot_amounts_nonnegative
      check (unit_cost_snapshot >= 0 and surcharge_applied >= 0 and discount_amount >= 0 and line_total >= 0);
  end if;
end
$$;

alter table public.store_quotes
  add column if not exists store_sales_mode_snapshot jsonb not null default '{}'::jsonb;
create unique index if not exists store_quotes_store_id_id_uidx
  on public.store_quotes(store_id, id);

alter table public.deliveries
  add column if not exists quote_id uuid,
  add column if not exists quote_items jsonb not null default '[]'::jsonb,
  add column if not exists store_sales_mode_snapshot jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'deliveries_store_quote_fk'
      and conrelid = 'public.deliveries'::regclass
  ) then
    alter table public.deliveries
      add constraint deliveries_store_quote_fk
      foreign key (store_id, quote_id) references public.store_quotes(store_id, id);
  end if;
end
$$;

alter table public.store_expenses
  add column if not exists cash_session_id uuid references public.cash_sessions(id),
  add column if not exists purchase_id uuid;

create table if not exists public.store_purchases (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  product_id uuid not null references public.products(id),
  sku text not null,
  product_name text not null,
  supplier text not null default '',
  pack_label text not null,
  pack_count integer not null check (pack_count > 0),
  units_per_pack integer not null check (units_per_pack in (1, 10, 15, 100)),
  received_units integer not null check (received_units > 0),
  purchase_total numeric(14,2) not null check (purchase_total >= 0),
  unit_cost_calculated numeric(14,4) not null check (unit_cost_calculated >= 0),
  payment_method text not null default 'Transferencia',
  inventory_impact boolean not null default true,
  cash_session_id uuid references public.cash_sessions(id),
  expense_id uuid references public.store_expenses(id),
  recorded_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (store_id, id),
  foreign key (store_id, product_id) references public.products(store_id, id)
);
alter table public.store_purchases
  add column if not exists payment_method text not null default 'Transferencia';

alter table public.store_expenses
  drop constraint if exists store_expenses_purchase_fk;
alter table public.store_expenses
  add constraint store_expenses_purchase_fk
  foreign key (purchase_id) references public.store_purchases(id) on delete set null;

create index if not exists store_purchases_store_created_idx
  on public.store_purchases(store_id, created_at desc);
create index if not exists store_purchases_store_product_idx
  on public.store_purchases(store_id, product_id, created_at desc);

alter table public.store_purchases enable row level security;
revoke all on table public.store_purchases from public, anon, authenticated;
grant select on table public.store_purchases to authenticated;
drop policy if exists store_purchases_select_admin on public.store_purchases;
create policy store_purchases_select_admin
  on public.store_purchases for select to authenticated
  using ((select public.is_store_admin(store_id)));

revoke insert, update, delete on table public.sale_items from public, anon, authenticated;
revoke insert, update, delete on table public.store_expenses from public, anon, authenticated;

create or replace function public.save_store_commercial_modes(
  p_store_slug text,
  p_allow_retail_sales boolean,
  p_allow_wholesale_boxes boolean,
  p_show_wholesale_in_storefront boolean
)
returns table (
  allow_retail_sales boolean,
  allow_wholesale_boxes boolean,
  show_wholesale_in_storefront boolean
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid;
begin
  select id into v_store_id from public.stores
  where slug = lower(trim(p_store_slug)) and public.is_store_admin(id)
  for update;
  if v_store_id is null then raise exception 'Solo propietarios o administradores pueden cambiar las modalidades'; end if;
  if p_allow_retail_sales is null or p_allow_wholesale_boxes is null then
    raise exception 'Selecciona el estado de cada modalidad';
  end if;
  if not p_allow_retail_sales and not p_allow_wholesale_boxes then
    raise exception 'Debe permanecer activa al menos una modalidad de venta';
  end if;
  update public.stores
  set allow_retail_sales = p_allow_retail_sales,
      allow_wholesale_boxes = p_allow_wholesale_boxes,
      show_wholesale_in_storefront = p_allow_wholesale_boxes
        and coalesce(p_show_wholesale_in_storefront, false),
      updated_at = now()
  where id = v_store_id;
  return query select store.allow_retail_sales, store.allow_wholesale_boxes,
                      store.show_wholesale_in_storefront
  from public.stores store where store.id = v_store_id;
end;
$$;

create or replace function public.get_public_commercial_settings(p_store_slug text)
returns table (
  allow_retail_sales boolean,
  allow_wholesale_boxes boolean,
  show_wholesale_in_storefront boolean,
  case_prices jsonb
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select store.allow_retail_sales,
         store.allow_wholesale_boxes,
         store.allow_wholesale_boxes and store.show_wholesale_in_storefront,
         case when store.allow_wholesale_boxes and store.show_wholesale_in_storefront then
           coalesce((
             select jsonb_object_agg(product.sku, jsonb_build_object(
               'case_10', product.case_price_10,
               'case_15', product.case_price_15,
               'case_100', product.case_price_100
             ))
             from public.products product
             where product.store_id = store.id and product.status = 'Activo'
           ), '{}'::jsonb)
         else '{}'::jsonb end
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and store.catalog_public_published
    and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until >= now());
$$;

create or replace function public.get_public_catalog(p_store_slug text)
returns table (
  store_id uuid, store_slug text, store_name text, whatsapp text, currency text, logo_url text,
  theme text, primary_color text, accent_color text, footer text, catalog_layout text,
  payment_provider text, payment_config jsonb, sku text, name text, brand text,
  category text, variants text, description text, stock integer, min_stock integer,
  image_url text, wholesale_price numeric, retail_price numeric,
  suggested_resale_price numeric, status text, brand_initials text, store_layout text,
  banner_title text, banner_subtitle text, require_customer_details boolean,
  brand_heading_font text, brand_texture_url text, instagram_url text, tiktok_url text,
  public_payment_link text, facebook_url text, youtube_url text, public_home_content jsonb,
  hero_image_url text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if p_store_slug is null or trim(p_store_slug) = '' then
    raise exception 'Slug de tienda requerido';
  end if;
  return query
  select
    store.id, store.slug, store.name, store.whatsapp, store.currency, store.logo_url, store.theme,
    store.primary_color, store.accent_color, store.footer, store.catalog_layout,
    store.payment_provider,
    jsonb_build_object(
      'account', coalesce(store.payment_config ->> 'account', ''),
      'instructions', coalesce(store.payment_config ->> 'instructions', ''),
      'receipt_whatsapp', case
        when jsonb_typeof(store.payment_config -> 'receipt_whatsapp') = 'boolean'
          then store.payment_config -> 'receipt_whatsapp'
        else 'true'::jsonb
      end
    ),
    product.sku, product.name, product.brand, product.category, product.variants,
    product.description, product.stock, product.min_stock, product.image_url,
    case when store.allow_wholesale_boxes then product.wholesale_price end,
    case when store.allow_retail_sales then product.retail_price end,
    case when store.allow_wholesale_boxes then product.suggested_resale_price end,
    product.status, store.brand_initials, store.store_layout, store.banner_title,
    store.banner_subtitle, store.require_customer_details, store.brand_heading_font,
    store.brand_texture_url, store.instagram_url, store.tiktok_url,
    case
      when store.payment_provider = 'bold'
        and (store.slug = 'nico-the-world' or (store.plan = 'pro' and store.plan_expires_at > now()))
        then store.public_payment_link
      else null
    end,
    store.facebook_url, store.youtube_url, store.public_home_content, store.hero_image_url
  from public.stores store
  left join public.products product on product.store_id = store.id
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and store.catalog_public_published
    and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until >= now())
    and (product.id is null or product.status = 'Activo')
  order by product.name nulls first;
end;
$$;

create or replace function public.can_place_order(
  p_store_slug text,
  p_sale_type text,
  p_buyer_store_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_supplier_id uuid;
  v_allow_retail boolean;
  v_allow_wholesale boolean;
  v_root boolean := public.is_ntw_master();
begin
  if auth.uid() is null or p_sale_type is null
     or p_sale_type not in ('Detal', 'Mayorista') then return false; end if;
  select store.id, store.allow_retail_sales, store.allow_wholesale_boxes
  into v_supplier_id, v_allow_retail, v_allow_wholesale
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until > now());
  if v_supplier_id is null then return false; end if;
  if v_root and exists (
    select 1 from public.stores store where store.id = v_supplier_id and store.slug = 'nico-the-world'
  ) then return false; end if;
  if p_sale_type = 'Detal' then
    return v_allow_retail and exists (
      select 1 from public.customer_accounts account
      where account.user_id = auth.uid() and account.store_id = v_supplier_id
    );
  end if;
  if not v_allow_wholesale or p_buyer_store_id is null
     or p_buyer_store_id = v_supplier_id or v_root then return false; end if;
  return public.is_store_admin(p_buyer_store_id)
    and exists (
      select 1 from public.stores buyer
      where buyer.id = p_buyer_store_id and buyer.active
        and buyer.ecosystem_status = 'active'
        and (buyer.active_until is null or buyer.active_until > now())
    )
    and exists (
      select 1 from public.store_purchase_relationships relationship
      where relationship.buyer_store_id = p_buyer_store_id
        and relationship.supplier_store_id = v_supplier_id
        and relationship.status = 'active'
    );
end;
$$;

create or replace function public.guard_store_sale_mode()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_allowed boolean;
begin
  select case new.sale_type
    when 'Detal' then store.allow_retail_sales
    when 'Mayorista' then store.allow_wholesale_boxes
    else false
  end into v_allowed
  from public.stores store where store.id = new.store_id;
  if v_allowed is distinct from true then
    raise exception 'La tienda no tiene activa la modalidad de venta solicitada';
  end if;
  return new;
end;
$$;

drop trigger if exists sales_guard_store_mode on public.sales;
create trigger sales_guard_store_mode
before insert or update of store_id, sale_type on public.sales
for each row execute function public.guard_store_sale_mode();

create or replace function public.snapshot_sale_item()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_sale public.sales%rowtype; v_store public.stores%rowtype; v_unit_cost numeric(14,2);
begin
  select * into v_sale from public.sales where id = new.sale_id and store_id = new.store_id;
  if v_sale.id is null then raise exception 'La venta del ítem no pertenece a esta tienda'; end if;
  select * into v_store from public.stores where id = new.store_id;
  select product.supplier_cost into v_unit_cost
  from public.products product
  where product.store_id = new.store_id and product.sku = new.sku
  for share;
  if not found then raise exception 'El producto del ítem no pertenece a esta tienda'; end if;
  new.store_sales_mode_snapshot := jsonb_build_object(
    'sale_type', v_sale.sale_type,
    'allow_retail_sales', v_store.allow_retail_sales,
    'allow_wholesale_boxes', v_store.allow_wholesale_boxes,
    'show_wholesale_in_storefront', v_store.show_wholesale_in_storefront
  );
  new.fulfillment_source := coalesce(nullif(new.fulfillment_source, ''), 'own_stock');
  new.pack_label := coalesce(nullif(new.pack_label, ''), 'Unidad');
  new.units_per_pack := greatest(1, coalesce(new.units_per_pack, 1));
  new.promo_tag := coalesce(new.promo_tag, '');
  new.unit_cost_snapshot := coalesce(v_unit_cost, 0);
  new.surcharge_applied := coalesce(new.surcharge_applied, 0);
  new.discount_amount := coalesce(new.discount_amount, 0);
  if new.line_total = 0 and new.subtotal <> 0 then new.line_total := new.subtotal; end if;
  new.gross_profit_snapshot := new.line_total - new.unit_cost_snapshot * new.quantity;
  return new;
end;
$$;

drop trigger if exists sale_items_snapshot_before_insert on public.sale_items;
create trigger sale_items_snapshot_before_insert
before insert on public.sale_items
for each row execute function public.snapshot_sale_item();

create or replace function public.guard_cash_session_update()
returns trigger
language plpgsql
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_cash_sales numeric(14,2);
  v_cash_expenses numeric(14,2);
begin
  if new.store_id is distinct from old.store_id
    or new.opened_by is distinct from old.opened_by
    or new.opened_at is distinct from old.opened_at
    or new.opening_cash is distinct from old.opening_cash then
    raise exception 'No se puede cambiar la tienda ni los datos de apertura de caja';
  end if;
  if old.status <> 'open' then
    raise exception 'Una sesión de caja cerrada no se puede modificar';
  end if;
  if new.status = 'closed' then
    select coalesce(sum(s.total), 0) into v_cash_sales
    from public.sales s
    where s.cash_session_id = old.id
      and s.store_id = old.store_id
      and s.payment_method = 'Efectivo'
      and s.payment_status = 'Pagado';
    select coalesce(sum(expense.amount), 0) into v_cash_expenses
    from public.store_expenses expense
    where expense.cash_session_id = old.id
      and expense.store_id = old.store_id
      and expense.payment_method = 'Efectivo';
    new.expected_cash := old.opening_cash + v_cash_sales - v_cash_expenses;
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

drop function if exists public.record_store_purchase(text,text,integer,integer,numeric,boolean,boolean,boolean,uuid,text);
create or replace function public.record_store_purchase(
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
  v_store_id uuid;
  v_product public.products%rowtype;
  v_purchase public.store_purchases;
  v_units integer;
  v_unit_cost numeric(14,4);
  v_expense_id uuid;
  v_pack_label text;
  v_session public.cash_sessions%rowtype;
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
    where session.id = p_cash_session_id and session.store_id = v_store_id and session.status = 'open'
    for update;
    if v_session.id is null then raise exception 'La sesión de caja no está abierta en esta tienda'; end if;
  end if;
  insert into public.store_purchases (
    store_id, product_id, sku, product_name, supplier, pack_label, pack_count,
    units_per_pack, received_units, purchase_total, unit_cost_calculated, payment_method,
    inventory_impact, cash_session_id, recorded_by
  ) values (
    v_store_id, v_product.id, v_product.sku, v_product.name,
    left(trim(coalesce(p_supplier, '')), 120), v_pack_label, p_pack_count,
    p_units_per_pack, v_units, p_total_cost, v_unit_cost, p_payment_method, p_affect_stock,
    case when p_cash_outflow then p_cash_session_id else null end, auth.uid()
  ) returning * into v_purchase;
  if p_affect_stock then
    update public.products
    set stock = stock + v_units,
        supplier_cost = v_unit_cost,
        status = case when status = 'Agotado' then 'Activo' else status end,
        updated_at = now()
    where id = v_product.id and store_id = v_store_id;
    insert into public.inventory_movements (
      store_id, product_id, sku, product_name, movement_type,
      quantity_change, balance_after, detail, created_by
    ) values (
      v_store_id, v_product.id, v_product.sku, v_product.name, 'Compra / ingreso',
      v_units, v_product.stock + v_units,
      v_pack_label || ' × ' || p_pack_count::text || ' · costo/unidad ' || v_unit_cost::text,
      auth.uid()
    );
  end if;
  if p_record_expense then
    insert into public.store_expenses (
      store_id, category, amount, expense_date, payment_method, vendor, note,
      created_by, cash_session_id, purchase_id
    ) values (
      v_store_id, 'mercancia', p_total_cost, current_date,
      p_payment_method,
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

create or replace function public.submit_store_quote(
  p_store_slug text,
  p_customer_name text,
  p_customer_phone text,
  p_sale_type text,
  p_items jsonb,
  p_reference text default ''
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
  v_store_id uuid;
  v_requires_customer boolean;
  v_allow_retail boolean;
  v_allow_wholesale boolean;
  v_show_wholesale boolean;
  v_lead_id uuid;
  v_quote_id uuid := gen_random_uuid();
  v_quote_number text;
  v_customer_name text := nullif(trim(coalesce(p_customer_name, '')), '');
  v_customer_phone text := regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_reference text := left(trim(coalesce(p_reference, '')), 500);
  v_item jsonb;
  v_product public.products%rowtype;
  v_promo public.store_promotions%rowtype;
  v_sku text;
  v_variant text;
  v_quantity integer;
  v_units_per_pack integer;
  v_units integer;
  v_pack_count integer;
  v_pack_label text;
  v_base_unit_price numeric(14,2);
  v_line_total numeric(14,2);
  v_discount numeric(14,2);
  v_promo_id uuid;
  v_promo_tier_index integer;
  v_promo_tier jsonb;
  v_promo_quantity integer;
  v_promo_total numeric(14,2);
  v_promo_tag text;
  v_total numeric(14,2) := 0;
  v_items jsonb := '[]'::jsonb;
  v_public_items jsonb := '[]'::jsonb;
  v_item_count integer;
  v_modes jsonb;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_store_slug is null or char_length(trim(p_store_slug)) > 80 then
    raise exception 'Tienda no válida';
  end if;
  if p_sale_type is null or p_sale_type not in ('Detal', 'Mayorista') then
    raise exception 'Tipo de cotización no válido';
  end if;
  if p_items is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'La cotización no contiene productos válidos';
  end if;
  v_item_count := jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > 40 then
    raise exception 'La cotización debe incluir entre 1 y 40 productos';
  end if;
  select store.id, store.require_customer_details, store.allow_retail_sales,
         store.allow_wholesale_boxes, store.show_wholesale_in_storefront
  into v_store_id, v_requires_customer, v_allow_retail, v_allow_wholesale, v_show_wholesale
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active and store.catalog_public_published
    and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until >= now());
  if v_store_id is null then raise exception 'La tienda no existe, está inactiva o no publica el catálogo'; end if;
  if p_sale_type = 'Detal' and not v_allow_retail then
    raise exception 'Esta tienda no tiene activa la venta al detal';
  end if;
  if p_sale_type = 'Mayorista' and not v_allow_wholesale then
    raise exception 'Esta tienda no tiene activa la venta mayorista por cajas';
  end if;
  v_modes := jsonb_build_object(
    'allow_retail_sales', v_allow_retail,
    'allow_wholesale_boxes', v_allow_wholesale,
    'show_wholesale_in_storefront', v_show_wholesale
  );
  if v_requires_customer and (v_customer_name is null or v_customer_phone = '') then
    raise exception 'Esta tienda solicita nombre y teléfono para cotizar';
  end if;
  if (v_customer_name is null) <> (v_customer_phone = '') then
    raise exception 'Completa nombre y teléfono para asociar la cotización';
  end if;
  if v_customer_name is not null and char_length(v_customer_name) > 100 then
    raise exception 'El nombre supera el límite permitido';
  end if;
  if v_customer_phone <> '' and char_length(v_customer_phone) not between 7 and 15 then
    raise exception 'El teléfono no tiene un formato válido';
  end if;
  if char_length(coalesce(p_reference, '')) > 1000 then
    raise exception 'La referencia supera el límite permitido';
  end if;

  if v_customer_name is not null then
    insert into public.store_leads as existing_lead
      (store_id, customer_name, customer_phone, notes, source)
    values (v_store_id, v_customer_name, v_customer_phone, v_reference, 'vitrina')
    on conflict (store_id, customer_phone)
    do update set customer_name = excluded.customer_name,
      notes = case when excluded.notes = '' then existing_lead.notes else excluded.notes end,
      source = 'vitrina', updated_at = now()
    returning id into v_lead_id;
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_sku := nullif(trim(v_item ->> 'sku'), '');
    v_variant := left(trim(coalesce(v_item ->> 'variant', 'Estándar')), 100);
    begin
      v_quantity := (v_item ->> 'quantity')::integer;
      v_units_per_pack := coalesce((v_item ->> 'units_per_pack')::integer, 1);
      v_promo_id := nullif(v_item ->> 'promo_id', '')::uuid;
      v_promo_tier_index := coalesce((v_item ->> 'promo_tier_index')::integer, -1);
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Cantidad, presentación o promoción no válida';
    end;
    if v_sku is null or v_quantity is null or v_quantity < 1 or v_quantity > 500
       or v_units_per_pack not in (1, 10, 15, 100) then
      raise exception 'Producto, presentación o cantidad de cotización no válida';
    end if;
    if v_units_per_pack > 1 and (p_sale_type <> 'Mayorista' or not v_allow_wholesale or not v_show_wholesale) then
      raise exception 'La venta por cajas no está publicada para esta tienda';
    end if;
    v_units := v_quantity * v_units_per_pack;
    if v_units > 1000000 then raise exception 'La cantidad solicitada supera el límite permitido'; end if;
    select product.* into v_product
    from public.products product
    where product.store_id = v_store_id and product.sku = v_sku and product.status = 'Activo'
    for share;
    if not found then raise exception 'Un producto ya no está disponible'; end if;
    if v_product.stock < v_units then raise exception 'Stock insuficiente para %', v_product.name; end if;
    if coalesce(trim(v_product.variants), '') = '' then
      if v_variant <> 'Estándar' then raise exception 'La variante de % ya no está disponible', v_product.name; end if;
    elsif not exists (
      select 1 from unnest(string_to_array(v_product.variants, ',')) available(value)
      where trim(available.value) = v_variant
    ) then raise exception 'La variante de % ya no está disponible', v_product.name;
    end if;

    if p_sale_type = 'Mayorista' then
      v_base_unit_price := v_product.wholesale_price;
    else
      v_base_unit_price := v_product.retail_price;
    end if;
    if v_units_per_pack = 10 then
      v_line_total := v_product.case_price_10 * v_quantity;
      v_pack_label := 'Caja × 10';
    elsif v_units_per_pack = 15 then
      v_line_total := v_product.case_price_15 * v_quantity;
      v_pack_label := 'Caja × 15';
    elsif v_units_per_pack = 100 then
      v_line_total := v_product.case_price_100 * v_quantity;
      v_pack_label := 'Caja × 100';
    else
      v_line_total := v_base_unit_price * v_units;
      v_pack_label := 'Unidad';
    end if;
    if v_units_per_pack > 1 and v_line_total <= 0 then
      raise exception 'No hay precio configurado para % de %', v_pack_label, v_product.name;
    end if;
    v_discount := 0;
    v_promo_tag := '';
    if v_promo_id is not null then
      if v_units_per_pack <> 1 or v_promo_tier_index < 0 then
        raise exception 'La promoción diaria solo aplica a unidades y requiere una escala';
      end if;
      select promo.* into v_promo
      from public.store_promotions promo
      where promo.id = v_promo_id and promo.store_id = v_store_id
        and promo.product_id = v_product.id and promo.active
        and (promo.starts_at is null or promo.starts_at <= now())
        and (promo.ends_at is null or promo.ends_at > now())
        and (promo.promo_variant = '' or promo.promo_variant = v_variant)
      for share;
      if not found then raise exception 'La promoción ya no está vigente para este producto'; end if;
      v_promo_tier := v_promo.price_tiers -> v_promo_tier_index;
      if v_promo_tier is null or jsonb_typeof(v_promo_tier) <> 'object' then
        raise exception 'La escala promocional ya no existe';
      end if;
      begin
        v_promo_quantity := coalesce(
          (v_promo_tier ->> 'quantity')::integer,
          nullif(substring(lower(coalesce(v_promo_tier ->> 'label', ''))
            from '^[[:space:]]*([0-9]{1,3})[[:space:]]*(x|×|unidades?)'), '')::integer,
          nullif(substring(lower(coalesce(v_promo_tier ->> 'label', ''))
            from 'caja[[:space:]]*[x×][[:space:]]*([0-9]{1,3})'), '')::integer,
          nullif(substring(lower(coalesce(v_promo_tier ->> 'label', ''))
            from 'caja[[:space:]]+([0-9]{1,3})'), '')::integer,
          1
        );
        v_promo_total := (v_promo_tier ->> 'price')::numeric;
      exception when invalid_text_representation or numeric_value_out_of_range then
        raise exception 'La escala promocional tiene un precio o cantidad no válido';
      end;
      if v_promo_quantity is null or v_promo_quantity < 1 or v_promo_quantity > 500
         or v_promo_total is null or v_promo_total < 0
         or v_promo_total > v_base_unit_price * v_promo_quantity then
        raise exception 'La escala promocional tiene un precio o cantidad no válido';
      end if;
      if v_quantity < v_promo_quantity then
        raise exception 'Agrega al menos % unidades para aplicar esta promoción', v_promo_quantity;
      end if;
      v_line_total := floor(v_quantity::numeric / v_promo_quantity)::integer * v_promo_total
        + mod(v_quantity, v_promo_quantity) * v_base_unit_price;
      v_discount := greatest(0, v_base_unit_price * v_quantity - v_line_total);
      v_promo_tag := coalesce(nullif(v_promo.promo_tag, ''), v_promo.title);
    end if;
    v_total := v_total + v_line_total;
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'sku', v_product.sku,
      'name', v_product.name,
      'variant', v_variant,
      'quantity', v_units,
      'pack_count', v_quantity,
      'units_per_pack', v_units_per_pack,
      'pack_label', v_pack_label,
      'unit_price', case when v_units > 0 then round(v_line_total / v_units, 2) else 0 end,
      'regular_unit_price', v_base_unit_price,
      'unit_cost_snapshot', v_product.supplier_cost,
      'fulfillment_source', 'own_stock',
      'promo_tag', v_promo_tag,
      'surcharge_applied', 0,
      'discount_amount', v_discount,
      'line_total', v_line_total,
      'subtotal', v_line_total,
      'gross_profit_snapshot', v_line_total - v_product.supplier_cost * v_units,
      'store_sales_mode_snapshot', v_modes
    ));
    v_public_items := v_public_items || jsonb_build_array(jsonb_build_object(
      'sku', v_product.sku,
      'name', v_product.name,
      'variant', v_variant,
      'quantity', v_units,
      'pack_count', v_quantity,
      'units_per_pack', v_units_per_pack,
      'pack_label', v_pack_label,
      'unit_price', case when v_units > 0 then round(v_line_total / v_units, 2) else 0 end,
      'regular_unit_price', v_base_unit_price,
      'promo_tag', v_promo_tag,
      'discount_amount', v_discount,
      'line_total', v_line_total,
      'subtotal', v_line_total
    ));
  end loop;

  v_quote_number := 'COT-' || to_char(now(), 'YYMMDD') || '-'
    || upper(substr(replace(v_quote_id::text, '-', ''), 1, 6));
  insert into public.store_quotes (
    id, store_id, lead_id, customer_name, customer_phone, quote_number,
    sale_type, quote_items, total, notes, store_sales_mode_snapshot
  ) values (
    v_quote_id, v_store_id, v_lead_id, coalesce(v_customer_name, ''),
    v_customer_phone, v_quote_number, p_sale_type, v_items, v_total, v_reference, v_modes
  );
  return query select v_quote_id, v_quote_number, v_total, v_public_items, v_reference;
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
  v_quote_id uuid;
  v_quote_number text;
  v_quote_items jsonb;
  v_public_quote_items jsonb;
  v_store_modes jsonb;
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
  v_payment_status text;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_fulfillment_type is null or p_fulfillment_type not in ('pickup', 'delivery') then
    raise exception 'Modalidad de entrega no válida';
  end if;
  if p_payment_method is null or p_payment_method not in ('transferencia', 'contra_entrega') then
    raise exception 'Método de pago no válido';
  end if;
  if v_location_mode not in ('pickup', 'current', 'live', 'manual') then
    raise exception 'Modo de ubicación no válido';
  end if;
  if (p_customer_lat is null) <> (p_customer_lng is null)
     or (p_customer_lat is not null and (p_customer_lat not between -90 and 90 or p_customer_lng not between -180 and 180)) then
    raise exception 'Ubicación GPS no válida';
  end if;
  select store.id, store.pickup_address, store.pickup_lat, store.pickup_lng
  into v_store_id, v_pickup_address, v_pickup_lat, v_pickup_lng
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active and store.catalog_public_published
    and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until >= now());
  if v_store_id is null then raise exception 'La tienda no existe, está inactiva o no publica el catálogo'; end if;

  if p_pickup_point_id is not null then
    select point.id, point.label, point.address, point.latitude, point.longitude
    into v_pickup_id, v_pickup_label, v_pickup_address, v_pickup_lat, v_pickup_lng
    from public.store_pickup_points point
    where point.id = p_pickup_point_id and point.store_id = v_store_id and point.active;
    if v_pickup_id is null then raise exception 'El punto de recogida ya no está disponible'; end if;
  else
    select point.id, point.label, point.address, point.latitude, point.longitude
    into v_pickup_id, v_pickup_label, v_pickup_address, v_pickup_lat, v_pickup_lng
    from public.store_pickup_points point
    where point.store_id = v_store_id and point.active
    order by point.is_default desc, point.created_at limit 1;
    if v_pickup_id is null then v_pickup_label := 'Punto de recogida'; end if;
  end if;

  if p_fulfillment_type = 'delivery' then
    if p_zone_id is null or v_address = '' then
      raise exception 'Selecciona una zona y escribe la dirección de entrega';
    end if;
    if char_length(v_phone) not between 7 and 15 then
      raise exception 'Un WhatsApp válido es obligatorio para enviar actualizaciones del domicilio';
    end if;
    select zone.reference_price, zone.name, zone.included_distance_km, zone.distance_rate_per_km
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
      v_fee := v_fee + ceil(greatest(0, v_distance - coalesce(v_included_distance, 0)))
        * coalesce(v_rate_per_km, 0);
    end if;
  else
    if p_zone_id is not null or v_address <> '' or p_customer_lat is not null then
      raise exception 'La recogida en tienda no debe incluir zona, dirección ni ubicación del domicilio';
    end if;
    v_location_mode := 'pickup';
  end if;

  select quote.quote_id, quote.quote_number, quote.total,
         quote.store_sales_mode_snapshot
  into v_quote_id, v_quote_number, v_order_total, v_store_modes
  from public.submit_store_quote(
    p_store_slug, nullif(trim(coalesce(p_customer_name, '')), ''),
    nullif(v_phone, ''), p_sale_type, p_items, v_notes
  ) quote;
  select quote.quote_items into v_quote_items
  from public.store_quotes quote
  where quote.id = v_quote_id and quote.store_id = v_store_id;
  select coalesce(jsonb_agg(item - array[
    'unit_cost_snapshot', 'gross_profit_snapshot', 'store_sales_mode_snapshot',
    'fulfillment_source', 'surcharge_applied'
  ]), '[]'::jsonb)
  into v_public_quote_items
  from jsonb_array_elements(coalesce(v_quote_items, '[]'::jsonb)) item;
  v_tracking_code := 'NTW-' || upper(replace(gen_random_uuid()::text, '-', ''));
  v_payment_status := case when p_payment_method = 'contra_entrega' then 'cash_on_delivery' else 'pending' end;
  insert into public.deliveries (
    store_id, tracking_code, customer_user_id, pickup_point_id, customer_name,
    customer_phone, fulfillment_type, payment_method, payment_status, zone_id,
    estimated_fee, order_total, address, customer_lat, customer_lng,
    customer_location_mode, customer_reference, notes, quote_id, quote_items,
    store_sales_mode_snapshot
  ) values (
    v_store_id, v_tracking_code, auth.uid(), v_pickup_id,
    coalesce(nullif(trim(p_customer_name), ''), 'Cliente'),
    v_phone, p_fulfillment_type, p_payment_method, v_payment_status,
    case when p_fulfillment_type = 'delivery' then p_zone_id else null end,
    v_fee, v_order_total, v_address, p_customer_lat, p_customer_lng,
    v_location_mode, v_reference, v_notes, v_quote_id, v_public_quote_items, v_store_modes
  );
  return query select v_tracking_code, v_quote_number, v_order_total, v_fee,
    p_fulfillment_type, v_zone_name, p_payment_method, v_public_quote_items, v_notes,
    v_payment_status, v_pickup_id, v_pickup_label, v_pickup_address, v_pickup_lat, v_pickup_lng;
end;
$$;

drop function if exists public.get_public_promotions(text);
create function public.get_public_promotions(p_store_slug text)
returns table (
  id uuid,
  product_sku text,
  product_name text,
  title text,
  media_type text,
  media_url text,
  price_tiers jsonb,
  whatsapp_copy text,
  sort_order integer,
  starts_at timestamptz,
  ends_at timestamptz,
  promo_tag text,
  promo_variant text
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select promo.id, product.sku, product.name, promo.title, promo.media_type,
    promo.media_url, promo.price_tiers, promo.whatsapp_copy, promo.sort_order,
    promo.starts_at, promo.ends_at, promo.promo_tag, promo.promo_variant
  from public.store_promotions promo
  join public.stores store on store.id = promo.store_id
  left join public.products product
    on product.id = promo.product_id and product.store_id = promo.store_id
    and product.status = 'Activo'
  where store.slug = lower(trim(p_store_slug))
    and store.active and store.catalog_public_published
    and store.ecosystem_status = 'active'
    and (store.active_until is null or store.active_until >= now())
    and promo.active
    and (promo.starts_at is null or promo.starts_at <= now())
    and (promo.ends_at is null or promo.ends_at > now())
  order by promo.sort_order, promo.created_at desc;
$$;

revoke all on function public.save_store_commercial_modes(text,boolean,boolean,boolean) from public, anon, authenticated;
revoke all on function public.get_public_commercial_settings(text) from public;
revoke all on function public.record_store_purchase(text,text,integer,integer,numeric,boolean,boolean,boolean,uuid,text,text) from public, anon, authenticated;
revoke all on function public.get_public_catalog(text) from public, anon, authenticated;
revoke all on function public.submit_store_quote(text,text,text,text,jsonb,text) from public, anon, authenticated;
revoke all on function public.create_public_delivery_v2(text,text,text,text,jsonb,text,text,uuid,text,numeric,numeric,text,uuid,text,text) from public, anon, authenticated;
revoke all on function public.get_public_promotions(text) from public;
grant execute on function public.save_store_commercial_modes(text,boolean,boolean,boolean) to authenticated;
grant execute on function public.get_public_commercial_settings(text) to anon, authenticated;
grant execute on function public.record_store_purchase(text,text,integer,integer,numeric,boolean,boolean,boolean,uuid,text,text) to authenticated;
grant execute on function public.get_public_catalog(text) to anon, authenticated;
grant execute on function public.submit_store_quote(text,text,text,text,jsonb,text) to authenticated;
grant execute on function public.create_public_delivery_v2(text,text,text,text,jsonb,text,text,uuid,text,numeric,numeric,text,uuid,text,text) to authenticated;
grant execute on function public.get_public_promotions(text) to anon, authenticated;

notify pgrst, 'reload schema';
