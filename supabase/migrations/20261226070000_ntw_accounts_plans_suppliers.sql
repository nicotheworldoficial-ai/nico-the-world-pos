alter table public.stores
  add column if not exists plan_expires_at timestamptz;

alter table public.stores alter column plan set default 'standard';
update public.stores set plan = 'standard' where plan = 'free';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.stores'::regclass
      and conname = 'stores_ntw_plan_check'
  ) then
    alter table public.stores
      add constraint stores_ntw_plan_check
      check (plan in ('standard', 'pro'));
  end if;
end
$$;

create table if not exists public.account_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  account_type text not null check (account_type in ('business', 'person')),
  created_at timestamptz not null default now()
);

create table if not exists public.customer_accounts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  phone text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, user_id),
  check (char_length(display_name) between 1 and 100),
  check (char_length(phone) <= 24)
);

create table if not exists public.store_suppliers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  contact_name text not null default '',
  phone text not null default '',
  email text not null default '',
  notes text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (char_length(name) between 1 and 120),
  check (char_length(contact_name) <= 100),
  check (char_length(phone) <= 32),
  check (char_length(email) <= 254),
  check (char_length(notes) <= 2000)
);

create index if not exists store_suppliers_store_name_idx
  on public.store_suppliers (store_id, name);
create index if not exists customer_accounts_user_store_idx
  on public.customer_accounts (user_id, store_id);

create table if not exists public.store_plan_events (
  id bigint generated always as identity primary key,
  store_id uuid not null references public.stores(id) on delete cascade,
  old_plan text not null,
  new_plan text not null,
  old_expires_at timestamptz,
  new_expires_at timestamptz,
  changed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.account_profiles enable row level security;
alter table public.customer_accounts enable row level security;
alter table public.store_suppliers enable row level security;
alter table public.store_plan_events enable row level security;

drop policy if exists account_profiles_read_self on public.account_profiles;
create policy account_profiles_read_self
  on public.account_profiles for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists customer_accounts_read_owner_or_staff on public.customer_accounts;
create policy customer_accounts_read_owner_or_staff
  on public.customer_accounts for select to authenticated
  using (
    user_id = (select auth.uid())
    or public.is_store_staff(store_id)
  );

drop policy if exists store_suppliers_select_staff on public.store_suppliers;
drop policy if exists store_suppliers_select_admin on public.store_suppliers;
create policy store_suppliers_select_admin
  on public.store_suppliers for select to authenticated
  using (public.is_store_admin(store_id));
drop policy if exists store_suppliers_insert_staff on public.store_suppliers;
drop policy if exists store_suppliers_insert_admin on public.store_suppliers;
create policy store_suppliers_insert_admin
  on public.store_suppliers for insert to authenticated
  with check (public.is_store_admin(store_id));
drop policy if exists store_suppliers_update_staff on public.store_suppliers;
drop policy if exists store_suppliers_update_admin on public.store_suppliers;
create policy store_suppliers_update_admin
  on public.store_suppliers for update to authenticated
  using (public.is_store_admin(store_id))
  with check (public.is_store_admin(store_id));
drop policy if exists store_suppliers_delete_staff on public.store_suppliers;
drop policy if exists store_suppliers_delete_admin on public.store_suppliers;
create policy store_suppliers_delete_admin
  on public.store_suppliers for delete to authenticated
  using (public.is_store_admin(store_id));

drop policy if exists store_plan_events_read_member on public.store_plan_events;
create policy store_plan_events_read_member
  on public.store_plan_events for select to authenticated
  using (public.is_store_member(store_id));

revoke all on public.account_profiles, public.customer_accounts, public.store_plan_events from anon, authenticated;
grant select on public.account_profiles, public.customer_accounts, public.store_plan_events to authenticated;
revoke all on public.store_suppliers from anon, authenticated;
grant select, insert, update, delete on public.store_suppliers to authenticated;

create or replace function public.is_ntw_master()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from auth.users u
      where u.id = auth.uid()
        and lower(coalesce(u.email, '')) = 'ncodeworldoficial@gmail.com'
        and u.email_confirmed_at is not null
    );
$$;

create or replace function public.is_ntw_master_store(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select public.is_ntw_master()
    and exists (
      select 1
      from public.stores s
      join public.store_members m on m.store_id = s.id
      where s.id = p_store_id
        and s.slug = 'nico-the-world'
        and m.user_id = auth.uid()
        and m.role = 'owner'
    );
$$;

create or replace function public.store_is_pro(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select public.is_ntw_master_store(p_store_id)
    or (
      public.is_store_member(p_store_id)
      and exists (
        select 1 from public.stores s
        where s.id = p_store_id
          and s.plan = 'pro'
          and s.plan_expires_at > now()
      )
    );
$$;

create or replace function public.store_has_feature(p_store_id uuid, p_feature text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select case p_feature
    when 'platform_management' then public.is_ntw_master()
    when 'advanced_branding' then public.store_is_pro(p_store_id)
    when 'scheduled_promotions' then public.store_is_pro(p_store_id)
    when 'expanded_deliveries' then public.store_is_pro(p_store_id)
    when 'multiuser' then public.store_is_pro(p_store_id)
    when 'bold_payments' then public.store_is_pro(p_store_id)
    else false
  end;
$$;

revoke all on function public.is_ntw_master() from public, anon;
revoke all on function public.is_ntw_master_store(uuid) from public, anon;
revoke all on function public.store_is_pro(uuid) from public, anon;
revoke all on function public.store_has_feature(uuid, text) from public, anon;
grant execute on function public.is_ntw_master() to authenticated;
grant execute on function public.is_ntw_master_store(uuid) to authenticated;
grant execute on function public.store_is_pro(uuid) to authenticated;
grant execute on function public.store_has_feature(uuid, text) to authenticated;

create or replace function public.create_store(
  p_slug text,
  p_name text,
  p_whatsapp text default '3212325713',
  p_currency text default 'COP'
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_slug text;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;
  if not exists (
    select 1 from public.account_profiles
    where user_id = auth.uid() and account_type = 'business'
  ) then
    raise exception 'Esta cuenta de cliente no puede crear una tienda de negocio';
  end if;

  v_slug := lower(trim(p_slug));
  v_slug := regexp_replace(v_slug, '[^a-z0-9-]', '-', 'g');
  v_slug := regexp_replace(v_slug, '-+', '-', 'g');
  v_slug := trim(both '-' from v_slug);
  if v_slug = '' then
    raise exception 'Slug inválido';
  end if;

  insert into public.stores (slug, name, whatsapp, currency)
  values (v_slug, trim(p_name), trim(p_whatsapp), trim(p_currency))
  returning id into v_store_id;

  insert into public.store_members (store_id, user_id, role)
  values (v_store_id, auth.uid(), 'owner');
  return v_store_id;
end;
$$;

revoke all on function public.create_store(text, text, text, text) from public, anon;
grant execute on function public.create_store(text, text, text, text) to authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_store_name text;
  v_slug text;
  v_account_type text;
  v_email text;
  v_customer_name text;
begin
  v_email := lower(coalesce(new.email, ''));
  perform set_config('ntw.auth_signup_user_id', new.id::text, true);
  perform set_config('ntw.auth_signup_email', v_email, true);
  v_account_type := lower(coalesce(new.raw_user_meta_data ->> 'account_type', 'business'));
  if v_email = 'ncodeworldoficial@gmail.com' then
    v_account_type := 'business';
  end if;
  if v_account_type not in ('business', 'person') then
    raise exception 'Tipo de cuenta no válido';
  end if;

  insert into public.account_profiles (user_id, account_type)
  values (new.id, v_account_type)
  on conflict (user_id) do update set account_type = excluded.account_type;

  if v_account_type = 'person' then
    v_slug := lower(trim(coalesce(new.raw_user_meta_data ->> 'store_slug', '')));
    if v_slug = '' then
      raise exception 'Selecciona una tienda para crear la cuenta de cliente';
    end if;
    select id into v_store_id
    from public.stores
    where slug = v_slug
      and active = true
      and (active_until is null or active_until >= now());
    if v_store_id is null then
      raise exception 'La tienda seleccionada no está disponible';
    end if;
    v_customer_name := coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
      'Cliente'
    );
    insert into public.customer_accounts (store_id, user_id, display_name, phone)
    values (
      v_store_id,
      new.id,
      left(v_customer_name, 100),
      left(coalesce(trim(new.raw_user_meta_data ->> 'phone'), ''), 24)
    )
    on conflict (store_id, user_id) do update
      set display_name = excluded.display_name,
          phone = excluded.phone,
          updated_at = now();
    return new;
  end if;

  if v_email = 'ncodeworldoficial@gmail.com' then
    select id into v_store_id
    from public.stores
    where slug = 'nico-the-world'
      and active = true
    for update;
    if v_store_id is null then
      raise exception 'No existe la tienda maestra nico-the-world';
    end if;
    insert into public.store_members (store_id, user_id, role)
    values (v_store_id, new.id, 'owner')
    on conflict (store_id, user_id) do nothing;
    return new;
  end if;

  v_store_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'store_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    'Mi tienda'
  );
  v_slug := 'store-' || replace(substr(new.id::text, 1, 8), '-', '');
  insert into public.stores (slug, name)
  values (v_slug, v_store_name)
  on conflict (slug) do nothing
  returning id into v_store_id;
  if v_store_id is null then
    select id into v_store_id from public.stores where slug = v_slug;
  end if;
  insert into public.store_members (store_id, user_id, role)
  values (v_store_id, new.id, 'owner')
  on conflict (store_id, user_id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

insert into public.account_profiles (user_id, account_type)
select distinct user_id, 'business'
from public.store_members
on conflict (user_id) do nothing;

create or replace function public.register_customer_account(
  p_store_slug text,
  p_name text,
  p_phone text default ''
)
returns table (display_name text, phone text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_name text;
  v_phone text;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;
  if not exists (
    select 1 from public.account_profiles
    where user_id = auth.uid() and account_type = 'person'
  ) then
    raise exception 'Esta cuenta no está registrada como cliente';
  end if;
  select id into v_store_id
  from public.stores
  where slug = lower(trim(p_store_slug))
    and active = true
    and (active_until is null or active_until >= now());
  if v_store_id is null then
    raise exception 'La tienda seleccionada no está disponible';
  end if;
  v_name := left(nullif(trim(p_name), ''), 100);
  v_phone := left(coalesce(trim(p_phone), ''), 24);
  if v_name is null then
    raise exception 'Ingresa tu nombre';
  end if;
  insert into public.customer_accounts (store_id, user_id, display_name, phone)
  values (v_store_id, auth.uid(), v_name, v_phone)
  on conflict (store_id, user_id) do update
    set display_name = excluded.display_name,
        phone = excluded.phone,
        updated_at = now();
  return query select v_name, v_phone;
end;
$$;

create or replace function public.get_customer_account(p_store_slug text)
returns table (store_id uuid, store_slug text, display_name text, phone text)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;
  if not exists (
    select 1 from public.account_profiles
    where user_id = auth.uid() and account_type = 'person'
  ) then
    raise exception 'Esta cuenta no está registrada como cliente';
  end if;
  return query
  select a.store_id, s.slug, a.display_name, a.phone
  from public.customer_accounts a
  join public.stores s on s.id = a.store_id
  where a.user_id = auth.uid()
    and s.slug = lower(trim(p_store_slug))
    and s.active = true
    and (s.active_until is null or s.active_until >= now());
end;
$$;

revoke all on function public.register_customer_account(text, text, text) from public, anon;
revoke all on function public.get_customer_account(text) from public, anon;
grant execute on function public.register_customer_account(text, text, text) to authenticated;
grant execute on function public.get_customer_account(text) to authenticated;

create or replace function public.enforce_store_plan_update()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if new.plan is distinct from old.plan
    or new.plan_expires_at is distinct from old.plan_expires_at then
    if not public.is_ntw_master() then
      raise exception 'Solo la cuenta maestra NTW POS puede cambiar el plan';
    end if;
    if new.plan = 'pro' and (new.plan_expires_at is null or new.plan_expires_at <= now()) then
      raise exception 'El plan Pro requiere una fecha de vencimiento futura';
    end if;
    if new.plan = 'standard' then
      new.plan_expires_at := null;
    end if;
  end if;

  if (
    new.brand_heading_font is distinct from old.brand_heading_font
    or new.brand_texture_url is distinct from old.brand_texture_url
    or new.instagram_url is distinct from old.instagram_url
    or new.tiktok_url is distinct from old.tiktok_url
  ) and not public.store_has_feature(new.id, 'advanced_branding') then
    raise exception 'La personalización avanzada requiere el plan Pro';
  end if;

  if (
    new.payment_provider is distinct from old.payment_provider
    or new.public_payment_link is distinct from old.public_payment_link
  ) and (
    new.payment_provider in ('bold', 'stripe')
    or new.public_payment_link is not null
  ) and not public.store_has_feature(new.id, 'bold_payments') then
    raise exception 'Los enlaces de pago externos requieren el plan Pro';
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_store_plan_update on public.stores;
create trigger enforce_store_plan_update
before update on public.stores
for each row execute function public.enforce_store_plan_update();

create or replace function public.enforce_product_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_limit integer := 100;
  v_count integer;
begin
  if tg_op = 'UPDATE' and new.store_id = old.store_id then
    return new;
  end if;
  if exists (
    select 1 from public.products p
    where p.store_id = new.store_id and p.sku = new.sku
  ) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.store_id::text, 0));
  if public.store_is_pro(new.store_id) then
    v_limit := 5000;
  end if;
  select count(*) into v_count from public.products where store_id = new.store_id;
  if v_count >= v_limit then
    raise exception 'Límite de productos alcanzado para este plan (%).', v_limit;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_product_plan_limit on public.products;
create trigger enforce_product_plan_limit
before insert or update on public.products
for each row execute function public.enforce_product_plan_limit();

create or replace function public.enforce_supplier_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_limit integer := 20;
  v_count integer;
begin
  if tg_op = 'UPDATE' and new.store_id = old.store_id then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.store_id::text || ':suppliers', 0));
  if public.store_is_pro(new.store_id) then
    v_limit := 1000;
  end if;
  select count(*) into v_count from public.store_suppliers where store_id = new.store_id;
  if v_count >= v_limit then
    raise exception 'Límite de proveedores alcanzado para este plan (%).', v_limit;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_supplier_plan_limit on public.store_suppliers;
create trigger enforce_supplier_plan_limit
before insert or update on public.store_suppliers
for each row execute function public.enforce_supplier_plan_limit();

create or replace function public.prevent_supplier_tenant_move()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if new.store_id is distinct from old.store_id then
    raise exception 'Un proveedor no se puede mover entre tiendas';
  end if;
  return new;
end;
$$;

drop trigger if exists prevent_supplier_tenant_move on public.store_suppliers;
create trigger prevent_supplier_tenant_move
before update on public.store_suppliers
for each row execute function public.prevent_supplier_tenant_move();

create or replace function public.enforce_promotion_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_count integer;
begin
  if public.store_is_pro(new.store_id) then
    return new;
  end if;
  if new.starts_at is not null or new.ends_at is not null then
    raise exception 'La programación de promociones requiere el plan Pro';
  end if;
  if new.active then
    perform pg_advisory_xact_lock(hashtextextended(new.store_id::text || ':promotions', 0));
    select count(*) into v_count
    from public.store_promotions p
    where p.store_id = new.store_id
      and p.active = true
      and p.id is distinct from new.id;
    if v_count >= 3 then
      raise exception 'El plan Estándar permite hasta 3 promociones activas';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_promotion_plan_limit on public.store_promotions;
create trigger enforce_promotion_plan_limit
before insert or update on public.store_promotions
for each row execute function public.enforce_promotion_plan_limit();

create or replace function public.enforce_member_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_member_count integer;
  v_is_master_store boolean;
  v_master_signup boolean;
begin
  select count(*) into v_member_count
  from public.store_members m
  where m.store_id = new.store_id
    and m.user_id <> new.user_id;
  select exists (select 1 from public.stores s where s.id = new.store_id and s.slug = 'nico-the-world')
    into v_is_master_store;
  v_master_signup := current_setting('ntw.auth_signup_user_id', true) = new.user_id::text
    and lower(coalesce(current_setting('ntw.auth_signup_email', true), '')) = 'ncodeworldoficial@gmail.com';
  if not public.store_is_pro(new.store_id)
    and not (v_master_signup and v_is_master_store)
    and v_member_count > 0 then
    raise exception 'El plan Estándar permite únicamente una cuenta por tienda';
  end if;
  if not public.store_is_pro(new.store_id)
    and new.role <> 'owner'
    and not (v_master_signup and v_is_master_store) then
    raise exception 'Los roles de equipo requieren el plan Pro';
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_member_plan_limit on public.store_members;
create trigger enforce_member_plan_limit
before insert or update on public.store_members
for each row execute function public.enforce_member_plan_limit();

create or replace function public.enforce_delivery_zone_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_limit integer := 3;
  v_count integer;
begin
  if tg_op = 'UPDATE' and new.store_id = old.store_id then
    return new;
  end if;
  if public.store_is_pro(new.store_id) then
    v_limit := 50;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.store_id::text || ':delivery-zones', 0));
  select count(*) into v_count from public.delivery_zones where store_id = new.store_id;
  if v_count >= v_limit then
    raise exception 'Límite de zonas de entrega alcanzado para este plan (%).', v_limit;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_delivery_zone_plan_limit on public.delivery_zones;
create trigger enforce_delivery_zone_plan_limit
before insert or update on public.delivery_zones
for each row execute function public.enforce_delivery_zone_plan_limit();

create or replace function public.enforce_courier_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_limit integer := 1;
  v_count integer;
begin
  if tg_op = 'UPDATE' and new.store_id = old.store_id then
    return new;
  end if;
  if public.store_is_pro(new.store_id) then
    v_limit := 25;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.store_id::text || ':couriers', 0));
  select count(*) into v_count from public.couriers where store_id = new.store_id;
  if v_count >= v_limit then
    raise exception 'Límite de domiciliarios alcanzado para este plan (%).', v_limit;
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_courier_plan_limit on public.couriers;
create trigger enforce_courier_plan_limit
before insert or update on public.couriers
for each row execute function public.enforce_courier_plan_limit();

create or replace function public.set_store_plan(
  p_store_id uuid,
  p_plan text,
  p_plan_expires_at timestamptz default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_old_plan text;
  v_old_expires_at timestamptz;
begin
  if not public.is_ntw_master() then
    raise exception 'Solo la cuenta maestra NTW POS puede administrar planes';
  end if;
  if p_plan not in ('standard', 'pro') then
    raise exception 'Plan no válido';
  end if;
  if p_plan = 'pro' and (p_plan_expires_at is null or p_plan_expires_at <= now()) then
    raise exception 'El plan Pro requiere una fecha de vencimiento futura';
  end if;
  if p_plan = 'standard' then
    p_plan_expires_at := null;
  end if;
  select plan, plan_expires_at into v_old_plan, v_old_expires_at
  from public.stores where id = p_store_id for update;
  if not found then
    raise exception 'La tienda no existe';
  end if;
  update public.stores
  set plan = p_plan, plan_expires_at = p_plan_expires_at
  where id = p_store_id;
  insert into public.store_plan_events
    (store_id, old_plan, new_plan, old_expires_at, new_expires_at, changed_by)
  values
    (p_store_id, v_old_plan, p_plan, v_old_expires_at, p_plan_expires_at, auth.uid());
end;
$$;

create or replace function public.get_platform_store_plans()
returns table (store_id uuid, store_slug text, plan text, plan_expires_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if not public.is_ntw_master() then
    raise exception 'Acceso exclusivo de la cuenta maestra NTW POS';
  end if;
  return query
  select s.id, s.slug, s.plan, s.plan_expires_at
  from public.stores s
  order by s.slug;
end;
$$;

revoke all on function public.set_store_plan(uuid, text, timestamptz) from public, anon;
revoke all on function public.get_platform_store_plans() from public, anon;
grant execute on function public.set_store_plan(uuid, text, timestamptz) to authenticated;
grant execute on function public.get_platform_store_plans() to authenticated;

notify pgrst, 'reload schema';
