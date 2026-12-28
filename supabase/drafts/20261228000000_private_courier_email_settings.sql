-- Borrador opcional; revisar y aplicar manualmente en Supabase.
-- Los secretos por tienda quedan fuera del esquema expuesto por PostgREST.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

create table if not exists private.courier_email_settings (
  store_id uuid primary key references public.stores(id) on delete cascade,
  provider text not null check (provider in ('apps_script', 'resend')),
  apps_script_webhook_url text,
  apps_script_token text,
  resend_api_key text,
  resend_from text,
  updated_at timestamptz not null default now(),
  constraint courier_email_settings_provider_fields_check check (
    (
      provider = 'apps_script'
      and coalesce(trim(apps_script_webhook_url), '') <> ''
      and apps_script_webhook_url ~* '^https://'
      and coalesce(trim(apps_script_token), '') <> ''
      and resend_api_key is null
      and resend_from is null
    )
    or
    (
      provider = 'resend'
      and coalesce(trim(resend_api_key), '') <> ''
      and coalesce(trim(resend_from), '') <> ''
      and apps_script_webhook_url is null
      and apps_script_token is null
    )
  )
);

alter table private.courier_email_settings enable row level security;
revoke all on table private.courier_email_settings from public, anon, authenticated;
grant select on table private.courier_email_settings to service_role;

create or replace function public.get_courier_email_settings(p_store_id uuid)
returns table (
  provider text,
  apps_script_webhook_url text,
  apps_script_token text,
  resend_api_key text,
  resend_from text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private, auth, pg_temp
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Acceso no autorizado' using errcode = '42501';
  end if;

  return query
  select
    settings.provider,
    settings.apps_script_webhook_url,
    settings.apps_script_token,
    settings.resend_api_key,
    settings.resend_from
  from private.courier_email_settings settings
  where settings.store_id = p_store_id;
end;
$$;

revoke all on function public.get_courier_email_settings(uuid) from public, anon, authenticated;
grant execute on function public.get_courier_email_settings(uuid) to service_role;
