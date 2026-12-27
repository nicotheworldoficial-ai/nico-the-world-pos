create or replace function public.is_valid_public_home_content(p_content jsonb)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_feature jsonb;
begin
  if jsonb_typeof(p_content) is distinct from 'object'
    or pg_column_size(p_content) > 8192
    or p_content - array['features', 'cta_label', 'cta_action']::text[] <> '{}'::jsonb
    or jsonb_typeof(p_content -> 'cta_label') is distinct from 'string'
    or char_length(coalesce(p_content ->> 'cta_label', '')) not between 1 and 60
    or jsonb_typeof(p_content -> 'cta_action') is distinct from 'string'
    or coalesce(p_content ->> 'cta_action', '') not in ('products', 'login', 'register-business') then
    return false;
  end if;

  if jsonb_typeof(p_content -> 'features') is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(p_content -> 'features') <> 4 then
    return false;
  end if;

  for v_feature in
    select value from jsonb_array_elements(p_content -> 'features')
  loop
    if jsonb_typeof(v_feature) is distinct from 'object'
      or v_feature - array['title', 'description']::text[] <> '{}'::jsonb
      or jsonb_typeof(v_feature -> 'title') is distinct from 'string'
      or jsonb_typeof(v_feature -> 'description') is distinct from 'string'
      or char_length(coalesce(v_feature ->> 'title', '')) not between 1 and 60
      or char_length(coalesce(v_feature ->> 'description', '')) not between 1 and 180 then
      return false;
    end if;
  end loop;

  return true;
end;
$$;

revoke all on function public.is_valid_public_home_content(jsonb) from public, anon;
grant execute on function public.is_valid_public_home_content(jsonb) to authenticated, service_role;

alter table public.stores
  add column if not exists public_home_content jsonb not null default
    '{
      "features": [
        {"title": "Catálogo actualizado", "description": "Productos, variantes y disponibilidad en una vitrina con tu marca."},
        {"title": "Domicilios", "description": "Organiza zonas, tarifas de referencia y coordinación de entregas."},
        {"title": "Seguimiento", "description": "Comparte códigos para que tus clientes consulten el estado de su entrega."},
        {"title": "Escalas y promociones", "description": "Publica precios por cantidad y promociones independientes del inventario."}
      ],
      "cta_label": "Explorar productos",
      "cta_action": "products"
    }'::jsonb;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.stores'::regclass
      and conname = 'stores_public_home_content_check'
  ) then
    alter table public.stores
      add constraint stores_public_home_content_check
      check (public.is_valid_public_home_content(public_home_content));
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
  public_payment_link text, facebook_url text, youtube_url text, public_home_content jsonb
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
    s.facebook_url, s.youtube_url, s.public_home_content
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

drop function if exists public.get_ecosystem_stores();
create function public.get_ecosystem_stores()
returns table (
  store_id uuid,
  store_slug text,
  store_name text,
  ecosystem_status text,
  plan text,
  plan_expires_at timestamptz,
  approved_at timestamptz,
  member_count bigint,
  created_at timestamptz,
  parent_store_id uuid,
  parent_store_slug text,
  predates_hierarchy boolean,
  is_store_active boolean,
  active_until timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_owner_store_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if public.is_ntw_master() then
    select id into v_owner_store_id from public.stores where slug = 'nico-the-world';
  else
    select pref.active_store_id into v_owner_store_id
    from public.account_preferences pref where pref.user_id = auth.uid();
    if v_owner_store_id is null or not public.is_store_admin(v_owner_store_id) then
      raise exception 'Selecciona una tienda administrada por esta cuenta';
    end if;
  end if;
  return query
  select child.id, child.slug, child.name, child.ecosystem_status,
    child.plan, child.plan_expires_at, child.approved_at,
    (select count(*) from public.store_members m where m.store_id = child.id),
    child.created_at, child.ecosystem_parent_store_id, parent.slug,
    null::boolean, -- Creation time alone cannot prove a row's origin.
    child.active, child.active_until
  from public.stores child
  join public.stores parent on parent.id = child.ecosystem_parent_store_id
  where child.ecosystem_parent_store_id = v_owner_store_id
    and child.id <> v_owner_store_id
    and child.slug <> 'nico-the-world'
  order by child.created_at desc;
end;
$$;

revoke all on function public.get_ecosystem_stores() from public, anon;
grant execute on function public.get_ecosystem_stores() to authenticated;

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
  public_home_content jsonb
)
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select
    s.id, s.slug, s.name, s.brand_initials, s.logo_url,
    s.banner_title, s.banner_subtitle, s.public_home_content
  from public.stores s
  where s.slug = lower(trim(p_store_slug))
    and s.active
    and s.ecosystem_status = 'active'
    and (s.active_until is null or s.active_until > now());
$$;

revoke all on function public.resolve_public_store_context(text) from public;
grant execute on function public.resolve_public_store_context(text) to anon, authenticated;

notify pgrst, 'reload schema';
