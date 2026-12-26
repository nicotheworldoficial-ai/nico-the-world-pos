-- Consolidación multi-tenant de Nico the World.
-- Idempotente: puede ejecutarse varias veces sin borrar datos.

alter table public.stores
  add column if not exists payment_provider text not null default 'manual',
  add column if not exists payment_config jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'stores_payment_provider_check'
      and conrelid = 'public.stores'::regclass
  ) then
    alter table public.stores
      add constraint stores_payment_provider_check
      check (payment_provider in ('manual', 'stripe'));
  end if;
end
$$;

-- Vista invoker: nunca debe depender de SECURITY DEFINER.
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
  s.payment_config,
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
  p.status
from public.stores s
left join public.products p on p.store_id = s.id
where s.active = true
  and (s.active_until is null or s.active_until >= now())
  and (p.id is null or p.status = 'Activo');

-- RPC pública controlada. Expone únicamente configuración pública y catálogo activo.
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
  status text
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
    s.payment_config,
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
    p.status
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
revoke execute on function public.get_public_catalog(text) from anon, authenticated;
grant execute on function public.get_public_catalog(text) to anon, authenticated;

-- Endurecer helpers de RLS: solo authenticated puede invocarlos.
create or replace function public.is_store_member(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.store_members sm
      where sm.store_id = p_store_id
        and sm.user_id = auth.uid()
    );
$$;

create or replace function public.is_store_admin(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.store_members sm
      where sm.store_id = p_store_id
        and sm.user_id = auth.uid()
        and sm.role in ('owner', 'admin')
    );
$$;

create or replace function public.is_store_staff(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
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

revoke all on function public.is_store_admin(uuid) from public;
revoke execute on function public.is_store_admin(uuid) from anon;
grant execute on function public.is_store_admin(uuid) to authenticated;

revoke all on function public.is_store_staff(uuid) from public;
revoke execute on function public.is_store_staff(uuid) from anon;
grant execute on function public.is_store_staff(uuid) to authenticated;

-- create_store solo puede ser invocada por usuarios autenticados.
revoke all on function public.create_store(text, text, text, text) from public;
revoke execute on function public.create_store(text, text, text, text) from anon;
grant execute on function public.create_store(text, text, text, text) to authenticated;

-- handle_new_user solo puede ejecutar el trigger de Auth.
revoke all on function public.handle_new_user() from public;
revoke execute on function public.handle_new_user() from anon, authenticated;

-- register_sale_atomic sigue siendo exclusiva para authenticated.
revoke all on function public.register_sale_atomic(uuid, uuid, text, text, jsonb, uuid) from public;
revoke execute on function public.register_sale_atomic(uuid, uuid, text, text, jsonb, uuid) from anon;
grant execute on function public.register_sale_atomic(uuid, uuid, text, text, jsonb, uuid) to authenticated;

-- RLS de caja: lectura por miembro, escritura por staff, cierre/borrado por admin.
alter table public.cash_sessions enable row level security;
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

drop policy if exists "cash_sessions_delete_admin" on public.cash_sessions;
create policy "cash_sessions_delete_admin"
on public.cash_sessions for delete
using (public.is_store_admin(store_id));

-- El catálogo público usa el RPC controlado. No conceder lectura directa de la vista.
revoke all on public.public_catalog from public;
revoke all on public.public_catalog from anon, authenticated;
