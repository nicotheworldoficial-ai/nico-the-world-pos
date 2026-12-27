alter table public.stores
  add column if not exists brand_initials text,
  add column if not exists store_layout text not null default 'cards',
  add column if not exists banner_title text not null default 'Tu tienda, a tu estilo.',
  add column if not exists banner_subtitle text not null default 'Productos seleccionados, precios claros y disponibilidad actualizada.';

update public.stores s
set brand_initials = coalesce((
  select string_agg(upper(left(parts.word, 1)), '' order by parts.ordinality)
  from unnest(regexp_split_to_array(trim(s.name), '\s+'))
    with ordinality as parts(word, ordinality)
  where parts.ordinality <= 3 and parts.word <> ''
), 'NTW')
where brand_initials is null or trim(brand_initials) = '';

alter table public.stores
  alter column brand_initials set default 'NTW',
  alter column brand_initials set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.stores'::regclass
      and conname = 'stores_store_layout_check'
  ) then
    alter table public.stores
      add constraint stores_store_layout_check
      check (store_layout in ('cards', 'list', 'compact'));
  end if;
end
$$;

create or replace view public.public_catalog
with (security_invoker = true) as
select
  s.slug as store_slug,
  s.name as store_name,
  s.whatsapp,
  s.currency,
  s.logo_url,
  s.theme,
  s.primary_color,
  s.accent_color,
  s.footer,
  s.catalog_layout,
  s.payment_provider,
  jsonb_build_object(
    'account', coalesce(s.payment_config ->> 'account', ''),
    'instructions', coalesce(s.payment_config ->> 'instructions', ''),
    'receipt_whatsapp', case
      when jsonb_typeof(s.payment_config -> 'receipt_whatsapp') = 'boolean'
        then s.payment_config -> 'receipt_whatsapp'
      else 'true'::jsonb
    end
  ) as payment_config,
  p.sku,
  p.name,
  p.brand,
  p.category,
  p.variants,
  p.description,
  p.stock,
  p.min_stock,
  p.image_url,
  p.wholesale_price,
  p.retail_price,
  p.suggested_resale_price,
  p.status,
  s.brand_initials,
  s.store_layout,
  s.banner_title,
  s.banner_subtitle
from public.stores s
left join public.products p on p.store_id = s.id
where s.active = true
  and (s.active_until is null or s.active_until >= now())
  and (p.id is null or p.status = 'Activo');

revoke all on public.public_catalog from public;
revoke all on public.public_catalog from anon, authenticated;

drop function if exists public.get_public_catalog(text);
create function public.get_public_catalog(p_store_slug text)
returns table (
  store_slug text,
  store_name text,
  whatsapp text,
  currency text,
  logo_url text,
  theme text,
  primary_color text,
  accent_color text,
  footer text,
  catalog_layout text,
  payment_provider text,
  payment_config jsonb,
  sku text,
  name text,
  brand text,
  category text,
  variants text,
  description text,
  stock integer,
  min_stock integer,
  image_url text,
  wholesale_price numeric,
  retail_price numeric,
  suggested_resale_price numeric,
  status text,
  brand_initials text,
  store_layout text,
  banner_title text,
  banner_subtitle text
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
    s.slug,
    s.name,
    s.whatsapp,
    s.currency,
    s.logo_url,
    s.theme,
    s.primary_color,
    s.accent_color,
    s.footer,
    s.catalog_layout,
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
    p.sku,
    p.name,
    p.brand,
    p.category,
    p.variants,
    p.description,
    p.stock,
    p.min_stock,
    p.image_url,
    p.wholesale_price,
    p.retail_price,
    p.suggested_resale_price,
    p.status,
    s.brand_initials,
    s.store_layout,
    s.banner_title,
    s.banner_subtitle
  from public.stores s
  left join public.products p on p.store_id = s.id
  where s.slug = lower(trim(p_store_slug))
    and s.active = true
    and (s.active_until is null or s.active_until >= now())
    and (p.id is null or p.status = 'Activo')
  order by p.name nulls first;
end;
$$;

revoke all on function public.get_public_catalog(text) from public;
grant execute on function public.get_public_catalog(text) to anon, authenticated;

notify pgrst, 'reload schema';
