alter table public.stores
  add column if not exists require_customer_details boolean not null default false;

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

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'store_leads' and column_name = 'name'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'store_leads' and column_name = 'customer_name'
  ) then
    alter table public.store_leads rename column name to customer_name;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'store_leads' and column_name = 'phone'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'store_leads' and column_name = 'customer_phone'
  ) then
    alter table public.store_leads rename column phone to customer_phone;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'store_quotes' and column_name = 'items'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'store_quotes' and column_name = 'quote_items'
  ) then
    alter table public.store_quotes rename column items to quote_items;
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'store_quotes' and column_name = 'reference'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'store_quotes' and column_name = 'notes'
  ) then
    alter table public.store_quotes rename column reference to notes;
  end if;
end;
$$;

alter table public.stores
  add column if not exists require_customer_details boolean not null default false;
alter table public.store_quotes
  add column if not exists customer_name text not null default '',
  add column if not exists customer_phone text not null default '';
create unique index if not exists store_leads_store_customer_phone_uidx
  on public.store_leads(store_id, customer_phone);

do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.store_quotes'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.store_quotes drop constraint %I', v_constraint.conname);
  end loop;

  update public.store_quotes
  set status = case lower(status)
    when 'pendiente' then 'pendiente'
    when 'enviada_whatsapp' then 'enviada_whatsapp'
    when 'contactada' then 'enviada_whatsapp'
    when 'convertida' then 'convertida'
    when 'cerrada' then 'convertida'
    else 'pendiente'
  end;
  alter table public.store_quotes alter column status set default 'pendiente';
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.store_quotes'::regclass
      and conname = 'store_quotes_status_check'
  ) then
    alter table public.store_quotes
      add constraint store_quotes_status_check
      check (status in ('pendiente', 'enviada_whatsapp', 'convertida'));
  end if;
end
$$;

create index if not exists store_leads_store_created_idx
  on public.store_leads(store_id, created_at desc);
create index if not exists store_quotes_store_created_idx
  on public.store_quotes(store_id, created_at desc);
create index if not exists store_quotes_lead_idx
  on public.store_quotes(store_id, lead_id);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.cash_sessions'::regclass
      and conname = 'cash_sessions_closing_cash_nonnegative'
  ) then
    alter table public.cash_sessions
      add constraint cash_sessions_closing_cash_nonnegative
      check (closing_cash is null or closing_cash >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.cash_sessions'::regclass
      and conname = 'cash_sessions_expected_cash_nonnegative'
  ) then
    alter table public.cash_sessions
      add constraint cash_sessions_expected_cash_nonnegative
      check (expected_cash is null or expected_cash >= 0);
  end if;
end
$$;

alter table public.store_leads enable row level security;
alter table public.store_quotes enable row level security;

revoke all on table public.store_leads, public.store_quotes from public, anon, authenticated;
grant select, update (notes) on table public.store_leads to authenticated;
grant select, update (notes, status) on table public.store_quotes to authenticated;

drop policy if exists "store_leads_select_member" on public.store_leads;
drop policy if exists "store_leads_select_staff" on public.store_leads;
create policy "store_leads_select_staff"
on public.store_leads for select
to authenticated
using ((select public.is_store_staff(store_id)));

drop policy if exists "store_leads_update_staff" on public.store_leads;
create policy "store_leads_update_staff"
on public.store_leads for update
to authenticated
using ((select public.is_store_staff(store_id)))
with check ((select public.is_store_staff(store_id)));

drop policy if exists "store_quotes_select_member" on public.store_quotes;
drop policy if exists "store_quotes_select_staff" on public.store_quotes;
create policy "store_quotes_select_staff"
on public.store_quotes for select
to authenticated
using ((select public.is_store_staff(store_id)));

drop policy if exists "store_quotes_update_staff" on public.store_quotes;
create policy "store_quotes_update_staff"
on public.store_quotes for update
to authenticated
using ((select public.is_store_staff(store_id)))
with check ((select public.is_store_staff(store_id)));

drop policy if exists "cash_sessions_select_member" on public.cash_sessions;
drop policy if exists "cash_sessions_delete_admin" on public.cash_sessions;
create policy "cash_sessions_select_member"
on public.cash_sessions for select
to authenticated
using ((select public.is_store_member(store_id)));

drop policy if exists "cash_sessions_insert_staff" on public.cash_sessions;
create policy "cash_sessions_insert_staff"
on public.cash_sessions for insert
to authenticated
with check (
  (select public.is_store_staff(store_id))
  and opened_by = (select auth.uid())
  and status = 'open'
  and closed_by is null
  and closing_cash is null
  and expected_cash is null
  and difference is null
  and closed_at is null
);

drop policy if exists "cash_sessions_update_admin_or_owner" on public.cash_sessions;
drop policy if exists "cash_sessions_update_admin_or_opener" on public.cash_sessions;
create policy "cash_sessions_update_admin_or_opener"
on public.cash_sessions for update
to authenticated
using (
  (select public.is_store_admin(store_id))
  or ((select public.is_store_staff(store_id)) and opened_by = (select auth.uid()) and status = 'open')
)
with check (
  (select public.is_store_admin(store_id))
  or ((select public.is_store_staff(store_id)) and opened_by = (select auth.uid()))
);

revoke all on table public.cash_sessions from public, anon, authenticated;
grant select, insert, update on table public.cash_sessions to authenticated;

create or replace function public.guard_cash_session_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_expected_cash numeric(14,2);
begin
  if new.store_id is distinct from old.store_id
    or new.opened_by is distinct from old.opened_by
    or new.opened_at is distinct from old.opened_at
    or new.opening_cash is distinct from old.opening_cash then
    raise exception 'No se puede cambiar la tienda ni los datos de apertura de caja';
  end if;

  if old.status <> 'open' then
    raise exception 'Una sesión de caja cerrada no se puede modificar';
  end if;

  if new.status = 'closed' then
    select old.opening_cash + coalesce(sum(s.total), 0)
    into v_expected_cash
    from public.sales s
    where s.cash_session_id = old.id
      and s.payment_method = 'Efectivo'
      and s.payment_status = 'Pagado';
    new.expected_cash := v_expected_cash;
    new.difference := new.closing_cash - v_expected_cash;
    if new.closed_by is distinct from auth.uid()
      or new.closed_at is null
      or new.closing_cash is null
      or new.expected_cash is null then
      raise exception 'Arqueo de cierre incompleto o inconsistente';
    end if;
  elsif new.status <> 'open'
    or new.closed_by is not null
    or new.closed_at is not null
    or new.closing_cash is not null
    or new.expected_cash is not null
    or new.difference is not null then
    raise exception 'Estado de sesión de caja no válido';
  end if;

  return new;
end;
$$;

drop trigger if exists cash_sessions_guard_update on public.cash_sessions;
create trigger cash_sessions_guard_update
before update on public.cash_sessions
for each row execute function public.guard_cash_session_update();

create or replace function public.guard_sale_cash_session()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_status text;
begin
  if new.cash_session_id is null then
    return new;
  end if;

  select cs.status
  into v_status
  from public.cash_sessions cs
  where cs.id = new.cash_session_id
    and cs.store_id = new.store_id
  for update;

  if not found or v_status <> 'open' then
    raise exception 'Sesión de caja inválida o cerrada';
  end if;
  return new;
end;
$$;

drop trigger if exists sales_guard_cash_session on public.sales;
create trigger sales_guard_cash_session
before insert on public.sales
for each row execute function public.guard_sale_cash_session();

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

insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', true)
on conflict (id) do update set public = true, name = excluded.name;

-- Public buckets serve known image URLs without granting public object listing.
drop policy if exists "product_images_public_read" on storage.objects;
drop policy if exists "product_images_member_upload" on storage.objects;
create policy "product_images_member_upload"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'product-images'
  and public.is_store_staff(public.storage_store_id(name))
);

drop policy if exists "product_images_member_update" on storage.objects;
create policy "product_images_member_update"
on storage.objects for update
to authenticated
using (
  bucket_id = 'product-images'
  and public.is_store_staff(public.storage_store_id(name))
)
with check (
  bucket_id = 'product-images'
  and public.is_store_staff(public.storage_store_id(name))
);

drop policy if exists "product_images_member_delete" on storage.objects;
create policy "product_images_member_delete"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'product-images'
  and public.is_store_staff(public.storage_store_id(name))
);

alter function public.get_public_catalog(text)
  set search_path = public, pg_temp;
alter function public.is_store_member(uuid)
  set search_path = public, pg_temp;
alter function public.is_store_admin(uuid)
  set search_path = public, pg_temp;
alter function public.is_store_staff(uuid)
  set search_path = public, pg_temp;
alter function public.create_store(text, text, text, text)
  set search_path = public, pg_temp;
alter function public.handle_new_user()
  set search_path = pg_catalog, public, auth, pg_temp;
alter function public.register_sale_atomic(uuid, uuid, text, text, jsonb, uuid)
  set search_path = public, pg_temp;

revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.is_store_member(uuid) from public, anon;
revoke all on function public.is_store_admin(uuid) from public, anon;
revoke all on function public.is_store_staff(uuid) from public, anon;
revoke all on function public.create_store(text, text, text, text) from public, anon;
revoke all on function public.register_sale_atomic(uuid, uuid, text, text, jsonb, uuid) from public, anon;
grant execute on function public.is_store_member(uuid) to authenticated;
grant execute on function public.is_store_admin(uuid) to authenticated;
grant execute on function public.is_store_staff(uuid) to authenticated;
grant execute on function public.create_store(text, text, text, text) to authenticated;
grant execute on function public.register_sale_atomic(uuid, uuid, text, text, jsonb, uuid) to authenticated;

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
  s.banner_subtitle,
  s.require_customer_details
from public.stores s
left join public.products p on p.store_id = s.id
where s.active = true
  and (s.active_until is null or s.active_until >= now())
  and (p.id is null or p.status = 'Activo');

revoke all on public.public_catalog from public, anon, authenticated;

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
    s.banner_subtitle,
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

create or replace function public.submit_store_quote(
  p_store_slug text,
  p_customer_name text,
  p_customer_phone text,
  p_sale_type text,
  p_items jsonb,
  p_reference text default ''
)
returns table (
  quote_id uuid,
  quote_number text,
  total numeric,
  quote_items jsonb,
  notes text
)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_store_id uuid;
  v_requires_customer boolean;
  v_lead_id uuid;
  v_quote_id uuid := gen_random_uuid();
  v_quote_number text;
  v_customer_name text := nullif(trim(coalesce(p_customer_name, '')), '');
  v_customer_phone text := regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_reference text := left(trim(coalesce(p_reference, '')), 500);
  v_item jsonb;
  v_product public.products%rowtype;
  v_sku text;
  v_variant text;
  v_quantity integer;
  v_unit_price numeric(14,2);
  v_total numeric(14,2) := 0;
  v_items jsonb := '[]'::jsonb;
  v_item_count integer;
begin
  if p_store_slug is null or char_length(trim(p_store_slug)) > 80 then
    raise exception 'Tienda no válida';
  end if;
  if p_sale_type is null or p_sale_type not in ('Detal', 'Mayorista') then
    raise exception 'Tipo de cotización no válido';
  end if;
  if p_items is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'La cotización no contiene productos válidos';
  end if;
  v_item_count := jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > 40 then
    raise exception 'La cotización debe incluir entre 1 y 40 productos';
  end if;

  select s.id, s.require_customer_details
  into v_store_id, v_requires_customer
  from public.stores s
  where s.slug = lower(trim(p_store_slug))
    and s.active = true
    and (s.active_until is null or s.active_until >= now());
  if v_store_id is null then
    raise exception 'La tienda no existe o está inactiva';
  end if;

  if v_requires_customer and (v_customer_name is null or v_customer_phone = '') then
    raise exception 'Esta tienda solicita nombre y teléfono para cotizar';
  end if;
  if (v_customer_name is null) <> (v_customer_phone = '') then
    raise exception 'Completa nombre y teléfono para asociar la cotización';
  end if;
  if v_customer_name is not null and char_length(v_customer_name) > 100 then
    raise exception 'El nombre supera el límite permitido';
  end if;
  if v_customer_phone <> '' and char_length(v_customer_phone) not between 7 and 15 then
    raise exception 'El teléfono no tiene un formato válido';
  end if;
  if char_length(coalesce(p_reference, '')) > 1000 then
    raise exception 'La referencia supera el límite permitido';
  end if;

  if v_customer_name is not null then
    insert into public.store_leads as existing_lead (store_id, customer_name, customer_phone, notes, source)
    values (v_store_id, v_customer_name, v_customer_phone, v_reference, 'vitrina')
    on conflict (store_id, customer_phone)
    do update set
      customer_name = excluded.customer_name,
      notes = case when excluded.notes = '' then existing_lead.notes else excluded.notes end,
      source = 'vitrina',
      updated_at = now()
    returning id into v_lead_id;
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_sku := nullif(trim(v_item ->> 'sku'), '');
    v_variant := left(trim(coalesce(v_item ->> 'variant', 'Estándar')), 100);
    begin
      v_quantity := (v_item ->> 'quantity')::integer;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Cantidad de producto no válida';
    end;
    if v_sku is null or v_quantity is null or v_quantity < 1 or v_quantity > 500 then
      raise exception 'Producto o cantidad de cotización no válida';
    end if;

    select p.*
    into v_product
    from public.products p
    where p.store_id = v_store_id
      and p.sku = v_sku
      and p.status = 'Activo'
    for share;
    if not found then
      raise exception 'Un producto ya no está disponible';
    end if;
    if v_product.stock < v_quantity then
      raise exception 'Stock insuficiente para %', v_product.name;
    end if;
    if coalesce(trim(v_product.variants), '') = '' then
      if v_variant <> 'Estándar' then
        raise exception 'La variante de % ya no está disponible', v_product.name;
      end if;
    elsif not exists (
      select 1
      from unnest(string_to_array(v_product.variants, ',')) available(value)
      where trim(available.value) = v_variant
    ) then
      raise exception 'La variante de % ya no está disponible', v_product.name;
    end if;

    v_unit_price := case
      when p_sale_type = 'Mayorista' then v_product.wholesale_price
      else v_product.retail_price
    end;
    v_total := v_total + v_unit_price * v_quantity;
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'sku', v_product.sku,
      'name', v_product.name,
      'variant', v_variant,
      'quantity', v_quantity,
      'unit_price', v_unit_price,
      'subtotal', v_unit_price * v_quantity
    ));
  end loop;

  v_quote_number := 'COT-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(replace(v_quote_id::text, '-', ''), 1, 6));

  insert into public.store_quotes (id, store_id, lead_id, customer_name, customer_phone, quote_number, sale_type, quote_items, total, notes)
  values (v_quote_id, v_store_id, v_lead_id, coalesce(v_customer_name, ''), v_customer_phone, v_quote_number, p_sale_type, v_items, v_total, v_reference);

  return query select v_quote_id, v_quote_number, v_total, v_items, v_reference;
end;
$$;

revoke all on function public.submit_store_quote(text, text, text, text, jsonb, text) from public;
grant execute on function public.submit_store_quote(text, text, text, text, jsonb, text) to anon, authenticated;

notify pgrst, 'reload schema';
