alter table public.customer_accounts
  add column if not exists address text not null default '',
  add column if not exists tax_id text not null default '';

alter table public.stores
  add column if not exists tax_id_type text,
  add column if not exists tax_id text,
  add column if not exists main_address text,
  add column if not exists requested_plan text;

alter table public.stores
  drop constraint if exists stores_requested_plan_check,
  add constraint stores_requested_plan_check
    check (requested_plan is null or requested_plan in ('standard','pro'));

alter table public.products
  add column if not exists warranty_months integer not null default 0 check (warranty_months >= 0),
  add column if not exists warranty_notes text not null default '';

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
  if not exists (
    select 1 from public.account_profiles
    where user_id=auth.uid() and account_type='person'
  ) then raise exception 'Esta cuenta no está registrada como cliente'; end if;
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

notify pgrst, 'reload schema';
