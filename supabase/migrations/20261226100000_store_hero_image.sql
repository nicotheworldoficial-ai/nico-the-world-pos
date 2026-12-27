alter table public.stores
  add column if not exists hero_image_url text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.stores'::regclass
      and conname = 'stores_hero_image_url_check'
  ) then
    alter table public.stores
      add constraint stores_hero_image_url_check
      check (
        hero_image_url is null
        or (
          char_length(hero_image_url) <= 2048
          and hero_image_url ~* '^https://[^[:space:]]+$'
        )
      );
  end if;
end
$$;

drop function if exists public.get_public_catalog(text);
create function public.get_public_catalog(p_store_slug text)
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
set search_path = public, pg_temp
as $$
begin
  if p_store_slug is null or trim(p_store_slug) = '' then
    raise exception 'Slug de tienda requerido';
  end if;
  return query
  select
    s.id, s.slug, s.name, s.whatsapp, s.currency, s.logo_url, s.theme,
    s.primary_color, s.accent_color, s.footer, s.catalog_layout,
    s.payment_provider,
    jsonb_build_object(
      'account', coalesce(s.payment_config ->> 'account', ''),
      'instructions', coalesce(s.payment_config ->> 'instructions', ''),
      'receipt_whatsapp', case
        when jsonb_typeof(s.payment_config -> 'receipt_whatsapp') = 'boolean'
          then s.payment_config -> 'receipt_whatsapp'
        else 'true'::jsonb
      end
    ),
    p.sku, p.name, p.brand, p.category, p.variants, p.description,
    p.stock, p.min_stock, p.image_url, p.wholesale_price, p.retail_price,
    p.suggested_resale_price, p.status, s.brand_initials, s.store_layout,
    s.banner_title, s.banner_subtitle, s.require_customer_details,
    s.brand_heading_font, s.brand_texture_url, s.instagram_url, s.tiktok_url,
    case
      when s.payment_provider = 'bold'
        and (s.slug = 'nico-the-world' or (s.plan = 'pro' and s.plan_expires_at > now()))
        then s.public_payment_link
      else null
    end,
    s.facebook_url, s.youtube_url, s.public_home_content, s.hero_image_url
  from public.stores s
  left join public.products p on p.store_id = s.id
  where s.slug = lower(trim(p_store_slug))
    and s.active = true
    and s.ecosystem_status = 'active'
    and (s.active_until is null or s.active_until >= now())
    and (p.id is null or p.status = 'Activo')
  order by p.name nulls first;
end;
$$;

revoke all on function public.get_public_catalog(text) from public;
grant execute on function public.get_public_catalog(text) to anon, authenticated;

drop function if exists public.resolve_public_store_context(text);
create function public.resolve_public_store_context(p_store_slug text)
returns table (
  store_id uuid,
  store_slug text,
  store_name text,
  brand_initials text,
  logo_url text,
  banner_title text,
  banner_subtitle text,
  public_home_content jsonb,
  hero_image_url text
)
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select
    s.id, s.slug, s.name, s.brand_initials, s.logo_url,
    s.banner_title, s.banner_subtitle, s.public_home_content, s.hero_image_url
  from public.stores s
  where s.slug = lower(trim(p_store_slug))
    and s.active
    and s.ecosystem_status = 'active'
    and (s.active_until is null or s.active_until > now());
$$;

revoke all on function public.resolve_public_store_context(text) from public;
grant execute on function public.resolve_public_store_context(text) to anon, authenticated;

notify pgrst, 'reload schema';
