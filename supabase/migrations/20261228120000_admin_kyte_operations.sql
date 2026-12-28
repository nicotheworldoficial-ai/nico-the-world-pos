alter table public.stores
  add column if not exists catalog_public_published boolean not null default true,
  add column if not exists receipt_settings jsonb not null default '{}'::jsonb;

create table if not exists public.store_expenses (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  category text not null check (category in ('mercancia', 'arriendo', 'domicilios', 'servicios', 'otros')),
  amount numeric(14,2) not null check (amount >= 0),
  expense_date date not null default current_date,
  payment_method text not null default 'Efectivo'
    check (payment_method in ('Efectivo', 'Nequi', 'Bancolombia', 'Transferencia')),
  vendor text not null default '',
  note text not null default '',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists store_expenses_store_date_idx
  on public.store_expenses(store_id, expense_date desc);

alter table public.store_expenses enable row level security;
drop policy if exists store_expenses_select_member on public.store_expenses;
create policy store_expenses_select_member
  on public.store_expenses for select to authenticated
  using ((select public.is_store_member(store_id)));
revoke all on table public.store_expenses from public, anon, authenticated;
grant select on table public.store_expenses to authenticated;

create or replace function public.save_store_expense(
  p_store_slug text,
  p_id uuid default null,
  p_category text default 'otros',
  p_amount numeric default 0,
  p_expense_date date default current_date,
  p_payment_method text default 'Efectivo',
  p_vendor text default '',
  p_note text default ''
)
returns public.store_expenses
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_row public.store_expenses;
begin
  select id into v_store_id
  from public.stores
  where slug = lower(trim(p_store_slug))
  limit 1;
  if v_store_id is null or not public.is_store_staff(v_store_id) then
    raise exception 'No tienes permisos para registrar gastos en esta tienda';
  end if;
  if p_category not in ('mercancia', 'arriendo', 'domicilios', 'servicios', 'otros')
     or p_amount < 0
     or p_payment_method not in ('Efectivo', 'Nequi', 'Bancolombia', 'Transferencia') then
    raise exception 'Datos de gasto no válidos';
  end if;
  if p_id is null then
    insert into public.store_expenses(
      store_id, category, amount, expense_date, payment_method, vendor, note, created_by
    ) values (
      v_store_id, p_category, p_amount, coalesce(p_expense_date, current_date),
      p_payment_method, left(trim(coalesce(p_vendor,'')), 120), left(trim(coalesce(p_note,'')), 2000),
      auth.uid()
    ) returning * into v_row;
  else
    update public.store_expenses
    set category = p_category,
        amount = p_amount,
        expense_date = coalesce(p_expense_date, current_date),
        payment_method = p_payment_method,
        vendor = left(trim(coalesce(p_vendor,'')), 120),
        note = left(trim(coalesce(p_note,'')), 2000),
        updated_at = now()
    where id = p_id and store_id = v_store_id
    returning * into v_row;
    if v_row.id is null then
      raise exception 'Gasto no encontrado';
    end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.delete_store_expense(p_store_slug text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid;
begin
  select id into v_store_id from public.stores where slug = lower(trim(p_store_slug)) limit 1;
  if v_store_id is null or not public.is_store_admin(v_store_id) then
    raise exception 'Solo propietarios o administradores pueden eliminar gastos';
  end if;
  delete from public.store_expenses where id = p_id and store_id = v_store_id;
  return found;
end;
$$;

create or replace function public.set_catalog_publication(p_store_slug text, p_published boolean)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid;
begin
  select id into v_store_id from public.stores where slug = lower(trim(p_store_slug)) limit 1;
  if v_store_id is null or not public.is_store_admin(v_store_id) then
    raise exception 'No tienes permisos para publicar el catálogo';
  end if;
  update public.stores
  set catalog_public_published = coalesce(p_published, true), updated_at = now()
  where id = v_store_id;
  return coalesce(p_published, true);
end;
$$;

create or replace function public.save_store_receipt_settings(p_store_slug text, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid; v_settings jsonb;
begin
  select id into v_store_id from public.stores where slug = lower(trim(p_store_slug)) limit 1;
  if v_store_id is null or not public.is_store_admin(v_store_id) then
    raise exception 'No tienes permisos para configurar recibos';
  end if;
  v_settings := jsonb_strip_nulls(coalesce(p_settings, '{}'::jsonb));
  update public.stores
  set receipt_settings = v_settings, updated_at = now()
  where id = v_store_id;
  return v_settings;
end;
$$;

create or replace function public.get_store_team_members(p_store_slug text)
returns table (
  user_id uuid,
  email text,
  role text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid;
begin
  select id into v_store_id from public.stores where slug = lower(trim(p_store_slug)) limit 1;
  if v_store_id is null or not public.is_store_member(v_store_id) then
    raise exception 'No tienes acceso al equipo de esta tienda';
  end if;
  return query
  select member.user_id,
         coalesce(auth_user.email, '')::text,
         member.role::text,
         member.created_at
  from public.store_members member
  left join auth.users auth_user on auth_user.id = member.user_id
  where member.store_id = v_store_id
  order by member.created_at asc;
end;
$$;

create or replace function public.update_store_team_member(
  p_store_slug text,
  p_user_id uuid,
  p_role text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid;
begin
  select id into v_store_id from public.stores where slug = lower(trim(p_store_slug)) limit 1;
  if v_store_id is null or not public.is_store_admin(v_store_id) then
    raise exception 'Solo propietarios o administradores pueden gestionar el equipo';
  end if;
  if p_role not in ('owner', 'admin', 'staff') then
    raise exception 'Rol no válido';
  end if;
  if p_user_id = auth.uid() and p_role <> 'owner' then
    raise exception 'No puedes quitar tu propio rol de propietario';
  end if;
  update public.store_members
  set role = p_role::public.store_role
  where store_id = v_store_id and user_id = p_user_id;
  return found;
end;
$$;

create or replace function public.remove_store_team_member(p_store_slug text, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_store_id uuid;
begin
  select id into v_store_id from public.stores where slug = lower(trim(p_store_slug)) limit 1;
  if v_store_id is null or not public.is_store_admin(v_store_id) then
    raise exception 'Solo propietarios o administradores pueden retirar miembros';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'No puedes retirarte a ti mismo';
  end if;
  delete from public.store_members
  where store_id = v_store_id and user_id = p_user_id;
  return found;
end;
$$;

revoke all on function public.save_store_expense(text,uuid,text,numeric,date,text,text,text) from public, anon, authenticated;
revoke all on function public.delete_store_expense(text,uuid) from public, anon, authenticated;
revoke all on function public.set_catalog_publication(text,boolean) from public, anon, authenticated;
revoke all on function public.save_store_receipt_settings(text,jsonb) from public, anon, authenticated;
revoke all on function public.get_store_team_members(text) from public, anon, authenticated;
revoke all on function public.update_store_team_member(text,uuid,text) from public, anon, authenticated;
revoke all on function public.remove_store_team_member(text,uuid) from public, anon, authenticated;
grant execute on function public.save_store_expense(text,uuid,text,numeric,date,text,text,text) to authenticated;
grant execute on function public.delete_store_expense(text,uuid) to authenticated;
grant execute on function public.set_catalog_publication(text,boolean) to authenticated;
grant execute on function public.save_store_receipt_settings(text,jsonb) to authenticated;
grant execute on function public.get_store_team_members(text) to authenticated;
grant execute on function public.update_store_team_member(text,uuid,text) to authenticated;
grant execute on function public.remove_store_team_member(text,uuid) to authenticated;

create or replace view public.public_catalog
with (security_invoker = true) as
select
  s.id as store_id,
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
  p.sku, p.name, p.brand, p.category, p.variants, p.description,
  p.stock, p.min_stock, p.image_url, p.wholesale_price, p.retail_price,
  p.suggested_resale_price, p.status,
  s.brand_initials, s.store_layout, s.banner_title, s.banner_subtitle,
  s.require_customer_details, s.brand_heading_font, s.brand_texture_url,
  s.instagram_url, s.tiktok_url, s.facebook_url, s.youtube_url,
  case
    when s.payment_provider = 'bold'
      and (s.slug = 'nico-the-world' or (s.plan = 'pro' and s.plan_expires_at > now()))
      then s.public_payment_link
    else null
  end as public_payment_link
from public.stores s
left join public.products p on p.store_id = s.id
where s.active = true
  and s.catalog_public_published = true
  and s.ecosystem_status = 'active'
  and (s.active_until is null or s.active_until >= now())
  and (p.id is null or p.status = 'Activo');

revoke all on public.public_catalog from public, anon, authenticated;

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
    and s.catalog_public_published = true
    and s.ecosystem_status = 'active'
    and (s.active_until is null or s.active_until >= now())
    and (p.id is null or p.status = 'Activo')
  order by p.name nulls first;
end;
$$;

revoke all on function public.get_public_catalog(text) from public;
grant execute on function public.get_public_catalog(text) to anon, authenticated;

notify pgrst, 'reload schema';
