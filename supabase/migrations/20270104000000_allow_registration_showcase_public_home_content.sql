begin;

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
  v_registration_showcase jsonb;
  v_slots jsonb;
  v_slot_value jsonb;
  v_key text;
  v_plan text;
  v_url text;
  v_canva_url text;
  v_canva_mode text;
begin
  if jsonb_typeof(p_content) is distinct from 'object'
    or pg_column_size(p_content) > 65536 then
    return false;
  end if;

  if p_content - array[
      'features', 'cta_label', 'cta_action', 'sections',
      'canva_catalog_url', 'canva_catalog_mode',
      'registration_showcase', 'pro_payment_qr', 'pro_payment_instructions'
    ]::text[] <> '{}'::jsonb
    or jsonb_typeof(p_content -> 'cta_label') is distinct from 'string'
    or char_length(coalesce(p_content ->> 'cta_label', '')) not between 1 and 60
    or jsonb_typeof(p_content -> 'cta_action') is distinct from 'string'
    or coalesce(p_content ->> 'cta_action', '') not in ('products', 'login', 'register-business') then
    return false;
  end if;

  if jsonb_typeof(p_content -> 'features') is distinct from 'array'
    or jsonb_array_length(p_content -> 'features') <> 4 then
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
    if jsonb_typeof(v_sections) is distinct from 'object'
      or pg_column_size(v_sections) > 4096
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
        if jsonb_typeof(v_sections -> v_key) is distinct from 'array'
          or jsonb_array_length(v_sections -> v_key) > 8 then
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

  v_registration_showcase := p_content -> 'registration_showcase';
  if v_registration_showcase is not null then
    if jsonb_typeof(v_registration_showcase) is distinct from 'object'
      or pg_column_size(v_registration_showcase) > 49152 then
      return false;
    end if;
    for v_plan, v_slots in
      select key, value from jsonb_each(v_registration_showcase)
    loop
      if v_plan not in ('standard', 'pro')
        or jsonb_typeof(v_slots) is distinct from 'object'
        or pg_column_size(v_slots) > 32768 then
        return false;
      end if;
      for v_key, v_slot_value in
        select key, value from jsonb_each(v_slots)
      loop
        if (v_plan = 'standard' and v_key not in (
              'dashboard', 'pos', 'inventory', 'suppliers',
              'crm', 'promotions', 'storefront', 'catalog'
            ))
          or (v_plan = 'pro' and v_key not in (
              'cash', 'finances', 'team', 'deliveries',
              'profile', 'settings', 'tracking'
            ))
          or jsonb_typeof(v_slot_value) is distinct from 'string' then
          return false;
        end if;
        v_url := v_slot_value #>> '{}';
        if char_length(v_url) > 2048
          or (v_url <> '' and (
            v_url <> btrim(v_url)
            or v_url !~* '^https?://[^[:space:]]+$'
          )) then
          return false;
        end if;
      end loop;
    end loop;
  end if;

  if p_content ? 'pro_payment_qr' then
    if jsonb_typeof(p_content -> 'pro_payment_qr') is distinct from 'string' then
      return false;
    end if;
    v_url := p_content ->> 'pro_payment_qr';
    if char_length(v_url) > 2048
      or (v_url <> '' and (
        v_url <> btrim(v_url)
        or v_url !~* '^https?://[^[:space:]]+$'
      )) then
      return false;
    end if;
  end if;

  if p_content ? 'pro_payment_instructions'
    and (
      jsonb_typeof(p_content -> 'pro_payment_instructions') is distinct from 'string'
      or char_length(p_content ->> 'pro_payment_instructions') > 500
    ) then
    return false;
  end if;

  return true;
end;
$$;

revoke all on function public.is_valid_public_home_content(jsonb) from public, anon;
grant execute on function public.is_valid_public_home_content(jsonb) to authenticated, service_role;

alter table public.stores
  drop constraint if exists stores_public_home_content_check;

alter table public.stores
  add constraint stores_public_home_content_check
  check (public.is_valid_public_home_content(public_home_content))
  not valid;

alter table public.stores
  validate constraint stores_public_home_content_check;

notify pgrst, 'reload schema';

commit;
