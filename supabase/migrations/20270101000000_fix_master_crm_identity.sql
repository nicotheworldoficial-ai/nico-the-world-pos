begin;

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

drop function if exists public.get_master_memberships();
create function public.get_master_memberships()
returns table (
  store_id uuid,
  company_name text,
  owner_email text,
  plan text,
  plan_status text,
  requested_plan text,
  billing_cycle text,
  plan_expires_at timestamptz,
  current_period_end timestamptz,
  subscription_updated_at timestamptz,
  was_pro boolean,
  payment_provider text,
  payment_reference text,
  payment_status text,
  voucher_status text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid;
begin
  v_root_store_id := public.require_ntw_master_store_id();
  return query
  select child.id,
         child.name::text,
         owner_user.email::text,
         child.plan,
         child.plan_status,
         child.requested_plan,
         child.billing_cycle,
         child.plan_expires_at,
         child.current_period_end,
         child.subscription_updated_at,
         coalesce(child.was_pro, false),
         coalesce(child.subscription_payment_provider, 'manual')::text,
         nullif(child.payment_provider_ref, '')::text,
         payment_event.status::text,
         voucher.status::text
  from public.stores child
  left join lateral (
    select u.email
    from public.store_members member
    join auth.users u on u.id = member.user_id
    where member.store_id = child.id
      and member.role = 'owner'
    order by member.created_at
    limit 1
  ) owner_user on true
  left join lateral (
    select event.status
    from public.subscription_payment_events event
    where event.store_id = child.id
      and (
        event.payment_reference = child.payment_provider_ref
        or child.payment_provider_ref is null
      )
    order by event.received_at desc
    limit 1
  ) payment_event on true
  left join lateral (
    select voucher.status
    from public.subscription_registration_vouchers voucher
    where voucher.store_id = child.id
    order by voucher.created_at desc
    limit 1
  ) voucher on true
  where child.ecosystem_parent_store_id = v_root_store_id
    and (
      child.plan = 'pro'
      or child.requested_plan = 'pro'
      or coalesce(child.was_pro, false)
      or child.plan_status in ('pending_payment', 'pending_approval')
    )
  order by child.name, child.id;
end;
$$;

revoke all on function public.get_master_memberships() from public, anon;
grant execute on function public.get_master_memberships() to authenticated;

notify pgrst, 'reload schema';
commit;
