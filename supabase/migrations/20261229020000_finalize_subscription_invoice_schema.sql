alter table public.stores
  add column if not exists plan_status text not null default 'standard',
  add column if not exists billing_cycle text,
  add column if not exists trial_ends_at timestamptz,
  add column if not exists current_period_end timestamptz,
  add column if not exists grace_until timestamptz,
  add column if not exists payment_provider text not null default '',
  add column if not exists payment_provider_ref text not null default '',
  add column if not exists subscription_updated_at timestamptz,
  add column if not exists tax_id_type text,
  add column if not exists tax_id text,
  add column if not exists main_address text,
  add column if not exists requested_plan text;

alter table public.stores
  drop constraint if exists stores_plan_status_check,
  add constraint stores_plan_status_check
    check (plan_status in ('standard','trial','active','grace','past_due','cancelled','inactive'));

alter table public.stores
  drop constraint if exists stores_billing_cycle_check,
  add constraint stores_billing_cycle_check
    check (billing_cycle is null or billing_cycle in ('monthly','annual'));

alter table public.stores
  drop constraint if exists stores_requested_plan_check,
  add constraint stores_requested_plan_check
    check (requested_plan is null or requested_plan in ('standard','pro'));

alter table public.customer_accounts
  add column if not exists address text not null default '',
  add column if not exists tax_id text not null default '';

alter table public.products
  add column if not exists warranty_months integer not null default 0 check (warranty_months >= 0),
  add column if not exists warranty_notes text not null default '';

alter table public.sales
  add column if not exists invoice_number text,
  add column if not exists store_tax_id_type_snapshot text not null default '',
  add column if not exists store_tax_id_snapshot text not null default '',
  add column if not exists store_address_snapshot text not null default '',
  add column if not exists voucher_status_snapshot text not null default 'sin_soporte',
  add column if not exists payment_reference_snapshot text not null default '',
  add column if not exists voucher_url_snapshot text not null default '';

update public.sales sale
set invoice_number = coalesce(sale.invoice_number, sale.sale_number)
where sale.invoice_number is null;

alter table public.sale_items
  add column if not exists warranty_months_snapshot integer not null default 0,
  add column if not exists warranty_notes_snapshot text not null default '';

create table if not exists public.platform_subscription_settings (
  id boolean primary key default true check (id),
  currency text not null default 'COP',
  monthly_price numeric(14,2) not null default 49000 check (monthly_price >= 0),
  annual_price numeric(14,2) not null default 490000 check (annual_price >= 0),
  trial_days integer not null default 14 check (trial_days between 0 and 365),
  grace_days integer not null default 2 check (grace_days between 0 and 30),
  updated_at timestamptz not null default now()
);

insert into public.platform_subscription_settings (
  id,currency,monthly_price,annual_price,trial_days,grace_days
) values (
  true,'COP',49000,490000,14,2
) on conflict (id) do nothing;

alter table public.platform_subscription_settings enable row level security;
drop policy if exists platform_subscription_settings_master_select on public.platform_subscription_settings;
create policy platform_subscription_settings_master_select
on public.platform_subscription_settings for select to authenticated
using (public.is_ntw_master());

drop policy if exists platform_subscription_settings_master_write on public.platform_subscription_settings;
create policy platform_subscription_settings_master_write
on public.platform_subscription_settings for all to authenticated
using (public.is_ntw_master())
with check (public.is_ntw_master());

revoke all on public.platform_subscription_settings from public, anon, authenticated;
grant select on public.platform_subscription_settings to authenticated;
grant update on public.platform_subscription_settings to authenticated;

create or replace function public.get_platform_subscription_settings()
returns table (
  currency text,
  monthly_price numeric,
  annual_price numeric,
  trial_days integer,
  grace_days integer
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select settings.currency,
         settings.monthly_price,
         settings.annual_price,
         settings.trial_days,
         settings.grace_days
  from public.platform_subscription_settings settings
  where settings.id = true;
$$;

revoke all on function public.get_platform_subscription_settings() from public, anon;
grant execute on function public.get_platform_subscription_settings() to anon, authenticated;

create or replace function public.get_store_subscription_status(p_store_slug text)
returns table (
  store_slug text,
  plan text,
  plan_status text,
  billing_cycle text,
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  grace_until timestamptz,
  payment_provider text,
  payment_provider_ref text
)
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select store.slug,
         store.plan,
         store.plan_status,
         store.billing_cycle,
         store.trial_ends_at,
         store.current_period_end,
         store.grace_until,
         store.payment_provider,
         case when public.is_store_admin(store.id) then store.payment_provider_ref else '' end
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and (public.is_store_admin(store.id) or public.is_ntw_master());
$$;

revoke all on function public.get_store_subscription_status(text) from public, anon;
grant execute on function public.get_store_subscription_status(text) to authenticated;

create or replace function public.register_customer_account(
  p_store_slug text,
  p_name text,
  p_phone text default '',
  p_address text default ''
)
returns table (display_name text, phone text, address text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_name text;
  v_phone text;
  v_address text;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select id into v_store_id
  from public.stores
  where slug=lower(trim(p_store_slug))
    and active=true
    and (active_until is null or active_until>=now());
  if v_store_id is null then raise exception 'La tienda seleccionada no está disponible'; end if;
  v_name := left(nullif(trim(p_name), ''),100);
  v_phone := left(coalesce(trim(p_phone), ''),24);
  v_address := left(coalesce(trim(p_address), ''),500);
  if v_name is null then raise exception 'Ingresa tu nombre'; end if;
  insert into public.customer_accounts (store_id,user_id,display_name,phone,address)
  values (v_store_id,auth.uid(),v_name,v_phone,v_address)
  on conflict (store_id,user_id) do update
    set display_name=excluded.display_name,
        phone=excluded.phone,
        address=excluded.address,
        updated_at=now();
  return query select v_name,v_phone,v_address;
end;
$$;

revoke all on function public.register_customer_account(text,text,text,text) from public,anon;
grant execute on function public.register_customer_account(text,text,text,text) to authenticated;

create or replace function public.snapshot_sale_invoice()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store public.stores%rowtype;
begin
  select * into v_store
  from public.stores
  where id = new.store_id;
  new.invoice_number := coalesce(nullif(trim(coalesce(new.invoice_number,'')),''), new.sale_number);
  new.store_tax_id_type_snapshot := coalesce(v_store.tax_id_type,'');
  new.store_tax_id_snapshot := coalesce(v_store.tax_id,'');
  new.store_address_snapshot := coalesce(v_store.main_address,v_store.pickup_address,'');
  new.voucher_status_snapshot := case
    when new.payment_method in ('Efectivo','Crédito') then 'conciliado'
    else 'pendiente_verificacion'
  end;
  return new;
end;
$$;

drop trigger if exists sales_snapshot_invoice_before_insert on public.sales;
create trigger sales_snapshot_invoice_before_insert
before insert on public.sales
for each row execute function public.snapshot_sale_invoice();

drop trigger if exists enforce_store_plan_update on public.stores;
update public.stores
set plan = 'pro',
    plan_status = 'active',
    billing_cycle = coalesce(billing_cycle,'annual'),
    plan_expires_at = coalesce(plan_expires_at,timestamptz '2999-12-31 23:59:59+00'),
    current_period_end = coalesce(current_period_end,timestamptz '2999-12-31 23:59:59+00'),
    subscription_updated_at = now()
where slug = 'nico-the-world';
create trigger enforce_store_plan_update
before update on public.stores
for each row execute function public.enforce_store_plan_update();

notify pgrst, 'reload schema';
