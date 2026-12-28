alter table public.products
  add column if not exists barcode text,
  add column if not exists warranty_months integer not null default 0,
  add column if not exists warranty_notes text not null default '',
  add column if not exists serial_or_imei text not null default '',
  add column if not exists abv_or_volume text not null default '',
  add column if not exists lot_code text not null default '',
  add column if not exists puffs integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'products_warranty_months_nonnegative'
      and conrelid = 'public.products'::regclass
  ) then
    alter table public.products
      add constraint products_warranty_months_nonnegative check (warranty_months >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'products_puffs_positive'
      and conrelid = 'public.products'::regclass
  ) then
    alter table public.products
      add constraint products_puffs_positive check (puffs is null or puffs > 0);
  end if;
end
$$;

create unique index if not exists products_store_barcode_uidx
  on public.products(store_id, lower(barcode))
  where barcode is not null and trim(barcode) <> '';

alter table public.sale_items
  add column if not exists warranty_months_snapshot integer not null default 0,
  add column if not exists warranty_notes_snapshot text not null default '';

create or replace function public.snapshot_sale_item()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_sale public.sales%rowtype;
  v_store public.stores%rowtype;
  v_product public.products%rowtype;
begin
  select * into v_sale
  from public.sales
  where id = new.sale_id and store_id = new.store_id;
  if v_sale.id is null then raise exception 'La venta del ítem no pertenece a esta tienda'; end if;

  select * into v_store from public.stores where id = new.store_id;
  select * into v_product
  from public.products
  where store_id = new.store_id and sku = new.sku
  for share;
  if v_product.id is null then raise exception 'El producto del ítem no pertenece a esta tienda'; end if;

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
  new.unit_cost_snapshot := coalesce(v_product.supplier_cost, 0);
  new.surcharge_applied := coalesce(new.surcharge_applied, 0);
  new.discount_amount := coalesce(new.discount_amount, 0);
  if new.line_total = 0 and new.subtotal <> 0 then new.line_total := new.subtotal; end if;
  new.gross_profit_snapshot := new.line_total - new.unit_cost_snapshot * new.quantity;
  new.warranty_months_snapshot := v_product.warranty_months;
  new.warranty_notes_snapshot := v_product.warranty_notes;
  return new;
end;
$$;

drop trigger if exists sale_items_snapshot_before_insert on public.sale_items;
create trigger sale_items_snapshot_before_insert
before insert on public.sale_items
for each row execute function public.snapshot_sale_item();

drop function if exists public.get_public_catalog(text);
create function public.get_public_catalog(p_store_slug text)
returns table (
  store_id uuid, store_slug text, store_name text, whatsapp text, currency text, logo_url text,
  theme text, primary_color text, accent_color text, footer text, catalog_layout text,
  payment_provider text, payment_config jsonb, sku text, name text, brand text,
  category text, variants text, description text, stock integer, min_stock integer,
  image_url text, puffs integer, abv_or_volume text, warranty_months integer,
  warranty_notes text, wholesale_price numeric, retail_price numeric,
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
    product.puffs, product.abv_or_volume, product.warranty_months, product.warranty_notes,
    case when store.allow_wholesale_boxes and store.show_wholesale_in_storefront then product.wholesale_price end,
    case when store.allow_retail_sales then product.retail_price end,
    case when store.allow_wholesale_boxes and store.show_wholesale_in_storefront then product.suggested_resale_price end,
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

revoke all on function public.snapshot_sale_item() from public, anon, authenticated;
grant execute on function public.snapshot_sale_item() to authenticated, service_role;
revoke all on function public.get_public_catalog(text) from public, anon, authenticated;
grant execute on function public.get_public_catalog(text) to anon, authenticated;

notify pgrst, 'reload schema';
