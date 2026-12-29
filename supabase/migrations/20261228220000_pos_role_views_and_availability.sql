-- Depende de 20261228210000_staff_roles_wholesale_and_private_vouchers.sql.

alter table public.products
  add column if not exists stock_minimo integer not null default 0 check (stock_minimo >= 0);

alter table public.products
  add column if not exists availability_mode text not null default 'en_sede'
  check (availability_mode in ('en_sede','bajo_pedido','descontinuado'));

update public.products
set stock_minimo = greatest(coalesce(min_stock,0),0)
where stock_minimo = 0 and coalesce(min_stock,0) > 0;

create or replace function public.sync_product_stock_minimum()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.min_stock is distinct from old.min_stock
     and new.stock_minimo is not distinct from old.stock_minimo then
    new.stock_minimo := greatest(coalesce(new.min_stock,0),0);
  elsif new.stock_minimo is distinct from old.stock_minimo then
    new.min_stock := greatest(coalesce(new.stock_minimo,0),0);
  end if;
  return new;
end;
$$;

drop trigger if exists sync_product_stock_minimum on public.products;
create trigger sync_product_stock_minimum
before update of min_stock, stock_minimo on public.products
for each row execute function public.sync_product_stock_minimum();

drop function if exists public.get_public_catalog(text);
create function public.get_public_catalog(p_store_slug text)
returns table (
  store_id uuid, store_slug text, store_name text, whatsapp text, currency text, logo_url text,
  theme text, primary_color text, accent_color text, footer text, catalog_layout text,
  payment_provider text, payment_config jsonb, sku text, name text, brand text,
  category text, variants text, description text, stock integer, min_stock integer,
  stock_minimo integer, availability_mode text,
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
    product.description, product.stock, product.min_stock,
    greatest(coalesce(product.stock_minimo,product.min_stock,0),0),
    coalesce(product.availability_mode,'en_sede'),
    product.image_url,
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
    and (product.id is null or (
      product.status = 'Activo'
      and coalesce(product.availability_mode,'en_sede') <> 'descontinuado'
    ))
  order by product.name nulls first;
end;
$$;

revoke all on function public.get_public_catalog(text) from public, anon, authenticated;
grant execute on function public.get_public_catalog(text) to anon, authenticated;

notify pgrst, 'reload schema';
