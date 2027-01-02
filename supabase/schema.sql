-- Nico the World - base multi-tienda
-- Ejecutar solo en un proyecto Supabase nuevo. No ejecutar contra un proyecto existente.

create extension if not exists pgcrypto;

do $$
begin
  if not exists (select 1 from pg_type where typname = 'store_role') then
    create type public.store_role as enum ('owner', 'admin', 'staff');
  end if;
end
$$;

create table if not exists public.stores (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  brand_initials text not null default 'NTW',
  whatsapp text not null default '3212325713',
  currency text not null default 'COP',
  logo_url text,
  theme text not null default 'oscuro',
  primary_color text not null default '#111310',
  accent_color text not null default '#c8f169',
  google_client_id text,
  footer text not null default 'Precios sujetos a disponibilidad. Venta exclusiva para mayores de edad.',
  catalog_layout text not null default 'tarjetas-ntw',
  store_layout text not null default 'cards' check (store_layout in ('cards', 'list', 'compact')),
  banner_title text not null default 'Tu tienda, a tu estilo.',
  banner_subtitle text not null default 'Productos seleccionados, precios claros y disponibilidad actualizada.',
  require_customer_details boolean not null default false,
  onboarding_complete boolean not null default false,
  payment_provider text not null default 'manual' check (payment_provider in ('manual', 'stripe')),
  payment_config jsonb not null default '{}'::jsonb,
  plan text not null default 'free',
  active boolean not null default true,
  active_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.store_members (
  store_id uuid not null references public.stores(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.store_role not null,
  created_at timestamptz not null default now(),
  primary key (store_id, user_id)
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  sku text not null,
  name text not null,
  brand text,
  category text,
  variants text,
  description text,
  supplier_cost numeric(14,2) not null default 0 check (supplier_cost >= 0),
  wholesale_price numeric(14,2) not null default 0 check (wholesale_price >= 0),
  retail_price numeric(14,2) not null default 0 check (retail_price >= 0),
  suggested_resale_price numeric(14,2) not null default 0 check (suggested_resale_price >= 0),
  stock integer not null default 0 check (stock >= 0),
  min_stock integer not null default 0 check (min_stock >= 0),
  image_url text,
  status text not null default 'Activo' check (status in ('Activo', 'Agotado', 'Oculto')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, sku)
);

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  phone text,
  credit_limit numeric(14,2) not null default 0 check (credit_limit >= 0),
  balance numeric(14,2) not null default 0 check (balance >= 0),
  due_date date,
  notes text,
  tags text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.store_leads (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  customer_name text not null check (char_length(trim(customer_name)) between 1 and 100),
  customer_phone text not null check (customer_phone ~ '^[0-9]{7,15}$'),
  notes text not null default '',
  source text not null default 'vitrina' check (source in ('vitrina', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, customer_phone),
  unique (store_id, id)
);

create table if not exists public.store_quotes (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  lead_id uuid,
  customer_name text not null default '',
  customer_phone text not null default '',
  quote_number text not null,
  sale_type text not null check (sale_type in ('Detal', 'Mayorista')),
  quote_items jsonb not null check (jsonb_typeof(quote_items) = 'array'),
  total numeric(14,2) not null check (total >= 0),
  notes text not null default '',
  status text not null default 'pendiente' check (status in ('pendiente', 'enviada_whatsapp', 'convertida')),
  created_at timestamptz not null default now(),
  unique (store_id, quote_number),
  foreign key (store_id, lead_id)
    references public.store_leads(store_id, id)
);

revoke all on table public.store_leads, public.store_quotes from public, anon, authenticated;
grant select, update (notes) on table public.store_leads to authenticated;
grant select, update (notes, status) on table public.store_quotes to authenticated;

create table if not exists public.cash_sessions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  opened_by uuid not null references auth.users(id),
  closed_by uuid references auth.users(id),
  opening_cash numeric(14,2) not null default 0 check (opening_cash >= 0),
  closing_cash numeric(14,2),
  expected_cash numeric(14,2),
  difference numeric(14,2),
  status text not null default 'open' check (status in ('open', 'closed')),
  opened_at timestamptz not null default now(),
  closed_at timestamptz
);

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  sale_number text not null,
  customer_id uuid references public.customers(id),
  customer_name text,
  customer_phone text,
  observation text not null default '',
  sale_type text not null check (sale_type in ('Detal', 'Mayorista')),
  payment_method text not null check (payment_method in ('Efectivo', 'Nequi', 'Bancolombia', 'Crédito')),
  payment_status text not null default 'Pagado' check (payment_status in ('Pagado', 'Pendiente')),
  total numeric(14,2) not null check (total >= 0),
  supplier_cost_total numeric(14,2) not null default 0 check (supplier_cost_total >= 0),
  gross_profit numeric(14,2) not null default 0,
  cash_session_id uuid references public.cash_sessions(id),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (store_id, sale_number)
);

create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  sale_id uuid not null references public.sales(id) on delete cascade,
  product_id uuid not null references public.products(id),
  sku text not null,
  name text not null,
  variant text,
  quantity integer not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  supplier_unit_cost numeric(14,2) not null default 0 check (supplier_unit_cost >= 0),
  subtotal numeric(14,2) not null check (subtotal >= 0)
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete cascade,
  sale_id uuid references public.sales(id),
  amount numeric(14,2) not null check (amount >= 0),
  method text not null check (method in ('Efectivo', 'Nequi', 'Bancolombia', 'Crédito')),
  remaining_balance numeric(14,2) not null check (remaining_balance >= 0),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  product_id uuid references public.products(id),
  sku text,
  product_name text,
  movement_type text not null,
  quantity_change integer not null,
  balance_after integer,
  detail text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create index if not exists products_store_status_idx on public.products(store_id, status);
create index if not exists sales_store_created_idx on public.sales(store_id, created_at desc);
create index if not exists customers_store_name_idx on public.customers(store_id, name);
create index if not exists inventory_store_created_idx on public.inventory_movements(store_id, created_at desc);
create index if not exists sale_items_store_sale_idx on public.sale_items(store_id, sale_id);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists stores_set_updated_at on public.stores;
create trigger stores_set_updated_at
before update on public.stores
for each row execute function public.set_updated_at();

drop trigger if exists products_set_updated_at on public.products;
create trigger products_set_updated_at
before update on public.products
for each row execute function public.set_updated_at();

drop trigger if exists customers_set_updated_at on public.customers;
create trigger customers_set_updated_at
before update on public.customers
for each row execute function public.set_updated_at();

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
        and lower(coalesce(u.email, '')) = 'nicotheworldoficial@gmail.com'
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
      select 1 from public.stores s
      where s.id = p_store_id and s.slug = 'nico-the-world'
    );
$$;

create or replace function public.is_store_member(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select auth.uid() is not null
    and (
      public.is_ntw_master_store(p_store_id)
      or exists (
        select 1
        from public.store_members sm
        where sm.store_id = p_store_id
          and sm.user_id = auth.uid()
      )
    );
$$;

create or replace function public.is_store_admin(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select auth.uid() is not null
    and (
      public.is_ntw_master_store(p_store_id)
      or exists (
        select 1
        from public.store_members sm
        where sm.store_id = p_store_id
          and sm.user_id = auth.uid()
          and sm.role in ('owner', 'admin')
      )
    );
$$;

create or replace function public.is_store_staff(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.store_members sm
      where sm.store_id = p_store_id
        and sm.user_id = auth.uid()
        and sm.role in ('owner', 'admin', 'staff')
    );
$$;

revoke all on function public.is_store_member(uuid) from public;
revoke execute on function public.is_store_member(uuid) from anon;
grant execute on function public.is_store_member(uuid) to authenticated;

revoke all on function public.is_ntw_master() from public, anon, authenticated;

revoke all on function public.is_ntw_master_store(uuid) from public, anon, authenticated;

revoke all on function public.is_store_admin(uuid) from public;
revoke execute on function public.is_store_admin(uuid) from anon;
grant execute on function public.is_store_admin(uuid) to authenticated;

revoke all on function public.is_store_staff(uuid) from public;
revoke execute on function public.is_store_staff(uuid) from anon;
grant execute on function public.is_store_staff(uuid) to authenticated;

alter table public.stores enable row level security;
alter table public.store_members enable row level security;
alter table public.products enable row level security;
alter table public.customers enable row level security;
alter table public.store_leads enable row level security;
alter table public.store_quotes enable row level security;
alter table public.cash_sessions enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.payments enable row level security;
alter table public.inventory_movements enable row level security;

drop policy if exists "stores_select_member" on public.stores;
create policy "stores_select_member"
on public.stores for select
using (public.is_store_member(id));

drop policy if exists "stores_update_admin" on public.stores;
create policy "stores_update_admin"
on public.stores for update
using (public.is_store_admin(id))
with check (public.is_store_admin(id));

drop policy if exists "store_members_select_member" on public.store_members;
create policy "store_members_select_member"
on public.store_members for select
using (public.is_store_member(store_id));

drop policy if exists "store_members_insert_admin" on public.store_members;
create policy "store_members_insert_admin"
on public.store_members for insert
with check (public.is_store_admin(store_id));

drop policy if exists "store_members_update_admin" on public.store_members;
create policy "store_members_update_admin"
on public.store_members for update
using (public.is_store_admin(store_id))
with check (public.is_store_admin(store_id));

drop policy if exists "store_members_delete_admin" on public.store_members;
create policy "store_members_delete_admin"
on public.store_members for delete
using (public.is_store_admin(store_id));

drop policy if exists "products_select_member" on public.products;
create policy "products_select_member"
on public.products for select
using (public.is_store_member(store_id));

drop policy if exists "products_insert_admin" on public.products;
create policy "products_insert_admin"
on public.products for insert
with check (public.is_store_admin(store_id));

drop policy if exists "products_update_admin" on public.products;
create policy "products_update_admin"
on public.products for update
using (public.is_store_admin(store_id))
with check (public.is_store_admin(store_id));

drop policy if exists "products_delete_admin" on public.products;
create policy "products_delete_admin"
on public.products for delete
using (public.is_store_admin(store_id));

drop policy if exists "customers_select_member" on public.customers;
create policy "customers_select_member"
on public.customers for select
using (public.is_store_member(store_id));

drop policy if exists "customers_insert_staff" on public.customers;
create policy "customers_insert_staff"
on public.customers for insert
with check (public.is_store_staff(store_id));

drop policy if exists "customers_update_staff" on public.customers;
create policy "customers_update_staff"
on public.customers for update
using (public.is_store_staff(store_id))
with check (public.is_store_staff(store_id));

drop policy if exists "customers_delete_admin" on public.customers;
create policy "customers_delete_admin"
on public.customers for delete
using (public.is_store_admin(store_id));

drop policy if exists "store_leads_select_member" on public.store_leads;
create policy "store_leads_select_member"
on public.store_leads for select
to authenticated
using (public.is_store_member(store_id));

drop policy if exists "store_leads_update_staff" on public.store_leads;
create policy "store_leads_update_staff"
on public.store_leads for update
to authenticated
using (public.is_store_staff(store_id))
with check (public.is_store_staff(store_id));

drop policy if exists "store_quotes_select_member" on public.store_quotes;
create policy "store_quotes_select_member"
on public.store_quotes for select
to authenticated
using (public.is_store_member(store_id));

drop policy if exists "store_quotes_update_staff" on public.store_quotes;
create policy "store_quotes_update_staff"
on public.store_quotes for update
to authenticated
using (public.is_store_staff(store_id))
with check (public.is_store_staff(store_id));

drop policy if exists "cash_sessions_select_member" on public.cash_sessions;
create policy "cash_sessions_select_member"
on public.cash_sessions for select
using (public.is_store_member(store_id));

drop policy if exists "cash_sessions_insert_staff" on public.cash_sessions;
create policy "cash_sessions_insert_staff"
on public.cash_sessions for insert
with check (public.is_store_staff(store_id));

drop policy if exists "cash_sessions_update_admin_or_owner" on public.cash_sessions;
create policy "cash_sessions_update_admin_or_owner"
on public.cash_sessions for update
using (
  public.is_store_admin(store_id)
  or (public.is_store_staff(store_id) and opened_by = auth.uid())
)
with check (
  public.is_store_admin(store_id)
  or (public.is_store_staff(store_id) and opened_by = auth.uid())
);

drop policy if exists "sales_select_member" on public.sales;
create policy "sales_select_member"
on public.sales for select
using (public.is_store_member(store_id));

drop policy if exists "sale_items_select_member" on public.sale_items;
create policy "sale_items_select_member"
on public.sale_items for select
using (public.is_store_member(store_id));

drop policy if exists "payments_select_member" on public.payments;
create policy "payments_select_member"
on public.payments for select
using (public.is_store_member(store_id));

drop policy if exists "payments_insert_staff" on public.payments;
create policy "payments_insert_staff"
on public.payments for insert
with check (public.is_store_staff(store_id));

drop policy if exists "payments_update_admin" on public.payments;
create policy "payments_update_admin"
on public.payments for update
using (public.is_store_admin(store_id))
with check (public.is_store_admin(store_id));

drop policy if exists "inventory_movements_select_member" on public.inventory_movements;
create policy "inventory_movements_select_member"
on public.inventory_movements for select
using (public.is_store_member(store_id));

-- Las ventas y movimientos se crean solo mediante register_sale_atomic.
-- Este enfoque evita inserts directos sin validar stock ni movimientos.

drop view if exists public.public_catalog;
create view public.public_catalog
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
  s.banner_subtitle,
  s.require_customer_details
from public.stores s
left join public.products p on p.store_id = s.id
where s.active = true
  and (s.active_until is null or s.active_until >= now())
  and (p.id is null or p.status = 'Activo');

revoke all on public.public_catalog from public;
revoke all on public.public_catalog from anon, authenticated;

drop function if exists public.get_public_catalog(text);
create or replace function public.get_public_catalog(p_store_slug text)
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
  banner_subtitle text,
  require_customer_details boolean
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
    s.slug, s.name, s.whatsapp, s.currency, s.logo_url, s.theme,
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
    p.stock, p.min_stock, p.image_url, p.wholesale_price,
    p.retail_price, p.suggested_resale_price, p.status,
    s.brand_initials, s.store_layout, s.banner_title, s.banner_subtitle,
    s.require_customer_details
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

-- Los clientes siguen limitados por RLS; la Edge Function recibe lectura por columna.
grant usage on schema public to anon, authenticated, service_role;
grant select (id, slug, name, logo_url) on public.stores to service_role;
grant select (store_id, user_id, role) on public.store_members to service_role;
grant select on
  public.stores,
  public.store_members,
  public.products,
  public.customers,
  public.store_leads,
  public.store_quotes,
  public.cash_sessions,
  public.sales,
  public.sale_items,
  public.payments,
  public.inventory_movements
to authenticated;

grant insert, update, delete on
  public.stores,
  public.store_members,
  public.products,
  public.customers,
  public.cash_sessions,
  public.sales,
  public.sale_items,
  public.payments,
  public.inventory_movements
to authenticated;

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

revoke all on function public.create_store(text, text, text, text) from public;
revoke execute on function public.create_store(text, text, text, text) from anon;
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
begin
  v_store_name := coalesce(
    nullif(new.raw_user_meta_data->>'store_name', ''),
    nullif(new.raw_user_meta_data->>'full_name', ''),
    'Mi tienda'
  );
  v_slug := 'store-' || replace(substr(new.id::text, 1, 8), '-', '');

  insert into public.stores (slug, name)
  values (v_slug, v_store_name)
  on conflict (slug) do nothing
  returning id into v_store_id;

  if v_store_id is null then
    select id into v_store_id
    from public.stores
    where slug = v_slug;
  end if;

  insert into public.store_members (store_id, user_id, role)
  values (v_store_id, new.id, 'owner')
  on conflict (store_id, user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

revoke all on function public.handle_new_user() from public;
revoke execute on function public.handle_new_user() from anon, authenticated;

create or replace function public.register_sale_atomic(
  p_store_id uuid,
  p_customer_id uuid,
  p_sale_type text,
  p_payment_method text,
  p_items jsonb,
  p_cash_session_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_item jsonb;
  v_sku text;
  v_variant text;
  v_quantity integer;
  v_product public.products%rowtype;
  v_unit_price numeric(14,2);
  v_sale_id uuid;
  v_sale_number text;
  v_customer_name text;
  v_customer_phone text;
  v_total numeric(14,2) := 0;
  v_cost_total numeric(14,2) := 0;
  v_payment_status text;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;

  if not public.is_store_staff(p_store_id) then
    raise exception 'No tienes permiso para registrar ventas en esta tienda';
  end if;

  if p_sale_type not in ('Detal', 'Mayorista') then
    raise exception 'Tipo de venta inválido';
  end if;

  if p_payment_method not in ('Efectivo', 'Nequi', 'Bancolombia', 'Crédito') then
    raise exception 'Método de pago inválido';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Agrega al menos un producto';
  end if;

  if not exists (
    select 1
    from public.stores s
    where s.id = p_store_id
      and s.active = true
      and (s.active_until is null or s.active_until >= now())
  ) then
    raise exception 'La tienda está inactiva o vencida';
  end if;

  if p_cash_session_id is not null then
    if not exists (
      select 1
      from public.cash_sessions cs
      where cs.id = p_cash_session_id
        and cs.store_id = p_store_id
        and cs.status = 'open'
    ) then
      raise exception 'Sesión de caja inválida o cerrada';
    end if;
  end if;

  if p_payment_method = 'Crédito' then
    if p_customer_id is null then
      raise exception 'La venta a crédito requiere un cliente';
    end if;
    v_payment_status := 'Pendiente';
  else
    v_payment_status := 'Pagado';
  end if;

  if p_customer_id is not null then
    select c.name, c.phone
      into v_customer_name, v_customer_phone
    from public.customers c
    where c.id = p_customer_id
      and c.store_id = p_store_id;
    if not found then
      raise exception 'Cliente inválido';
    end if;
  end if;

  v_sale_number := 'V-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));

  insert into public.sales (
    store_id, sale_number, customer_id, customer_name, customer_phone,
    sale_type, payment_method, payment_status,
    total, supplier_cost_total, gross_profit, cash_session_id, created_by
  )
  values (
    p_store_id, v_sale_number, p_customer_id, v_customer_name, v_customer_phone,
    p_sale_type, p_payment_method, v_payment_status,
    0, 0, 0, p_cash_session_id, auth.uid()
  )
  returning id into v_sale_id;

  for v_item in select jsonb_array_elements(p_items)
  loop
    v_sku := trim(coalesce(v_item->>'sku', ''));
    v_variant := nullif(trim(coalesce(v_item->>'variant', '')), '');
    v_quantity := (coalesce(v_item->>'quantity', '0'))::integer;

    if v_sku = '' or v_quantity <= 0 then
      raise exception 'Datos de producto inválidos';
    end if;

    select *
      into v_product
    from public.products p
    where p.store_id = p_store_id
      and p.sku = v_sku
    for update;

    if not found then
      raise exception 'Producto no encontrado: %', v_sku;
    end if;

    if v_product.status <> 'Activo' then
      raise exception 'Producto no activo: %', v_sku;
    end if;

    if v_product.stock < v_quantity then
      raise exception 'Stock insuficiente para %', v_sku;
    end if;

    if p_sale_type = 'Mayorista' then
      v_unit_price := v_product.wholesale_price;
    else
      v_unit_price := v_product.retail_price;
    end if;

    update public.products
    set stock = stock - v_quantity,
        updated_at = now()
    where id = v_product.id;

    insert into public.sale_items (
      store_id, sale_id, product_id, sku, name, variant,
      quantity, unit_price, supplier_unit_cost, subtotal
    )
    values (
      p_store_id, v_sale_id, v_product.id, v_product.sku, v_product.name,
      v_variant, v_quantity, v_unit_price, v_product.supplier_cost,
      v_unit_price * v_quantity
    );

    insert into public.inventory_movements (
      store_id, product_id, sku, product_name, movement_type,
      quantity_change, balance_after, detail, created_by
    )
    values (
      p_store_id, v_product.id, v_product.sku, v_product.name,
      'Venta POS', -v_quantity,
      v_product.stock - v_quantity,
      p_sale_type || ' · ' || p_payment_method,
      auth.uid()
    );

    v_total := v_total + v_unit_price * v_quantity;
    v_cost_total := v_cost_total + v_product.supplier_cost * v_quantity;
  end loop;

  if p_payment_method = 'Crédito' then
    update public.customers
    set balance = balance + v_total,
        updated_at = now()
    where id = p_customer_id
      and store_id = p_store_id;

    if not found then
      raise exception 'No se pudo actualizar el saldo del cliente';
    end if;

    if (select balance from public.customers where id = p_customer_id and store_id = p_store_id)
       > (select credit_limit from public.customers where id = p_customer_id and store_id = p_store_id)
    then
      raise exception 'La venta supera el cupo de crédito del cliente';
    end if;
  else
    insert into public.payments (
      store_id, customer_id, sale_id, amount, method,
      remaining_balance, created_by
    )
    values (
      p_store_id,
      p_customer_id,
      v_sale_id,
      v_total,
      p_payment_method,
      0,
      auth.uid()
    )
    on conflict do nothing;
  end if;

  update public.sales
  set total = v_total,
      supplier_cost_total = v_cost_total,
      gross_profit = v_total - v_cost_total
  where id = v_sale_id;

  return jsonb_build_object(
    'sale_id', v_sale_id,
    'sale_number', v_sale_number,
    'total', v_total,
    'supplier_cost_total', v_cost_total,
    'gross_profit', v_total - v_cost_total,
    'payment_status', v_payment_status
  );
end;
$$;

revoke all on function public.register_sale_atomic(uuid, uuid, text, text, jsonb, uuid) from public;
revoke execute on function public.register_sale_atomic(uuid, uuid, text, text, jsonb, uuid) from anon;
grant execute on function public.register_sale_atomic(uuid, uuid, text, text, jsonb, uuid) to authenticated;

-- Storage: crear el bucket público product-images si la extensión de Storage existe.
insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', true)
on conflict (id) do update set public = excluded.public, name = excluded.name;

-- Los objetos usan ruta <store_id>/<archivo>.
drop policy if exists "product_images_public_read" on storage.objects;

create or replace function public.storage_store_id(p_object_name text)
returns uuid
language plpgsql
immutable
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_store_segment text;
begin
  v_store_segment := split_part(p_object_name, '/', 1);
  if v_store_segment !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or split_part(p_object_name, '/', 2) = '' then
    return null;
  end if;
  return v_store_segment::uuid;
end;
$$;
revoke all on function public.storage_store_id(text) from public;
grant execute on function public.storage_store_id(text) to authenticated;

drop policy if exists "product_images_member_upload" on storage.objects;
create policy "product_images_member_upload"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'product-images'
  and public.is_store_member(public.storage_store_id(name))
);

drop policy if exists "product_images_member_update" on storage.objects;
create policy "product_images_member_update"
on storage.objects for update
to authenticated
using (
  bucket_id = 'product-images'
  and public.is_store_member(public.storage_store_id(name))
)
with check (
  bucket_id = 'product-images'
  and public.is_store_member(public.storage_store_id(name))
);

drop policy if exists "product_images_member_delete" on storage.objects;
create policy "product_images_member_delete"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'product-images'
  and public.is_store_member(public.storage_store_id(name))
);
