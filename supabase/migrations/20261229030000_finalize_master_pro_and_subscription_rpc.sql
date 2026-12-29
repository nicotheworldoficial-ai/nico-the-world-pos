-- Elimina temporalmente el trigger administrativo solo durante el backfill seguro.
-- Lo restaura inmediatamente después para que las tiendas hijas sigan protegidas.
drop trigger if exists enforce_store_plan_update on public.stores;

update public.stores
set plan = 'pro',
    plan_expires_at = coalesce(plan_expires_at, timestamptz '2999-12-31 23:59:59+00'),
    plan_status = 'active',
    billing_cycle = coalesce(billing_cycle, 'annual'),
    current_period_end = coalesce(current_period_end, timestamptz '2999-12-31 23:59:59+00'),
    subscription_updated_at = now()
where slug = 'nico-the-world';

create trigger enforce_store_plan_update
before update on public.stores
for each row execute function public.enforce_store_plan_update();

alter table public.stores
  add column if not exists plan_status text,
  add column if not exists billing_cycle text,
  add column if not exists trial_ends_at timestamptz,
  add column if not exists current_period_end timestamptz,
  add column if not exists grace_until timestamptz,
  add column if not exists payment_provider text,
  add column if not exists payment_provider_ref text,
  add column if not exists subscription_updated_at timestamptz;

alter table public.stores
  drop constraint if exists stores_plan_status_check,
  add constraint stores_plan_status_check
    check (plan_status is null or plan_status in ('standard','trial','active','grace','past_due','cancelled','inactive'));

alter table public.stores
  drop constraint if exists stores_billing_cycle_check,
  add constraint stores_billing_cycle_check
    check (billing_cycle is null or billing_cycle in ('monthly','annual'));

alter table public.stores
  alter column plan_status set default 'standard';

update public.stores
set plan_status = coalesce(plan_status, 'standard'),
    payment_provider = coalesce(payment_provider, ''),
    payment_provider_ref = coalesce(payment_provider_ref, '')
where slug is not null;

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
grant select,update on public.platform_subscription_settings to authenticated;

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

notify pgrst, 'reload schema';
