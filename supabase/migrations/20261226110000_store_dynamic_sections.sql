create or replace function public.is_valid_public_home_content(p_content jsonb)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_feature jsonb;
  v_sections jsonb;
  v_sku jsonb;
  v_key text;
  v_canva_url text;
  v_canva_mode text;
begin
  if jsonb_typeof(p_content) is distinct from 'object'
    or pg_column_size(p_content) > 8192 then
    return false;
  end if;

  if p_content - array[
      'features', 'cta_label', 'cta_action', 'sections',
      'canva_catalog_url', 'canva_catalog_mode'
    ]::text[] <> '{}'::jsonb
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

  v_sections := p_content -> 'sections';
  if v_sections is not null then
    if jsonb_typeof(v_sections) is distinct from 'object' then
      return false;
    end if;
    if pg_column_size(v_sections) > 4096
      or v_sections - array[
        'show_upcoming', 'upcoming_skus', 'show_featured',
        'featured_skus', 'show_promotions'
      ]::text[] <> '{}'::jsonb then
      return false;
    end if;

    foreach v_key in array array['show_upcoming', 'show_featured', 'show_promotions']
    loop
      if v_sections ? v_key and jsonb_typeof(v_sections -> v_key) is distinct from 'boolean' then
        return false;
      end if;
    end loop;

    foreach v_key in array array['upcoming_skus', 'featured_skus']
    loop
      if v_sections ? v_key then
        if jsonb_typeof(v_sections -> v_key) is distinct from 'array' then
          return false;
        end if;
        if jsonb_array_length(v_sections -> v_key) > 8 then
          return false;
        end if;
        for v_sku in
          select value from jsonb_array_elements(v_sections -> v_key) as entries(value)
        loop
          if jsonb_typeof(v_sku) is distinct from 'string'
            or char_length(btrim(v_sku #>> '{}')) not between 1 and 80 then
            return false;
          end if;
        end loop;
        if (
          select count(distinct value)
          from jsonb_array_elements(v_sections -> v_key) as entries(value)
        ) <> jsonb_array_length(v_sections -> v_key) then
          return false;
        end if;
      end if;
    end loop;
  end if;

  if p_content ? 'canva_catalog_url'
    and jsonb_typeof(p_content -> 'canva_catalog_url') is distinct from 'string' then
    return false;
  end if;
  if p_content ? 'canva_catalog_mode'
    and jsonb_typeof(p_content -> 'canva_catalog_mode') is distinct from 'string' then
    return false;
  end if;
  v_canva_url := btrim(coalesce(p_content ->> 'canva_catalog_url', ''));
  v_canva_mode := coalesce(p_content ->> 'canva_catalog_mode', 'link');
  if char_length(v_canva_url) > 2048
    or v_canva_mode not in ('link', 'embed')
    or (
      v_canva_url <> ''
      and v_canva_url !~* '^https://(www\.)?canva\.com/design/[a-z0-9_-]+/(view|share(/preview)?)/?$'
    )
    or (
      v_canva_mode = 'embed'
      and v_canva_url <> ''
      and v_canva_url !~* '^https://(www\.)?canva\.com/design/[a-z0-9_-]+/view/?$'
    ) then
    return false;
  end if;

  return true;
end;
$$;

revoke all on function public.is_valid_public_home_content(jsonb) from public, anon;
grant execute on function public.is_valid_public_home_content(jsonb) to authenticated, service_role;

alter table public.stores
  alter column public_home_content set default
  '{
    "features": [
      {"title": "Catálogo actualizado", "description": "Productos, variantes y disponibilidad en una vitrina con tu marca."},
      {"title": "Domicilios", "description": "Organiza zonas, tarifas de referencia y coordinación de entregas."},
      {"title": "Seguimiento", "description": "Comparte códigos para que tus clientes consulten el estado de su entrega."},
      {"title": "Escalas y promociones", "description": "Publica precios por cantidad y promociones independientes del inventario."}
    ],
    "cta_label": "Explorar productos",
    "cta_action": "products",
    "sections": {
      "show_upcoming": false,
      "upcoming_skus": [],
      "show_featured": false,
      "featured_skus": [],
      "show_promotions": true
    },
    "canva_catalog_url": "",
    "canva_catalog_mode": "link"
  }'::jsonb;

update public.stores
set public_home_content = public_home_content || jsonb_build_object(
  'sections',
  coalesce(
    public_home_content -> 'sections',
    '{"show_upcoming":false,"upcoming_skus":[],"show_featured":false,"featured_skus":[],"show_promotions":true}'::jsonb
  ),
  'canva_catalog_url', coalesce(public_home_content -> 'canva_catalog_url', '""'::jsonb),
  'canva_catalog_mode', coalesce(public_home_content -> 'canva_catalog_mode', '"link"'::jsonb)
)
where not (public_home_content ? 'sections')
   or not (public_home_content ? 'canva_catalog_url')
   or not (public_home_content ? 'canva_catalog_mode');
