alter table public.stores
  add column if not exists requested_plan text,
  add column if not exists plan_status text,
  add column if not exists billing_cycle text;

alter table public.stores drop constraint if exists stores_requested_plan_check;
alter table public.stores add constraint stores_requested_plan_check
  check (requested_plan is null or requested_plan in ('standard','pro'));

alter table public.stores drop constraint if exists stores_plan_status_check;
alter table public.stores add constraint stores_plan_status_check
  check (plan_status is null or plan_status in (
    'standard','trial','active','grace','past_due','cancelled','inactive',
    'pending_payment','pending_approval'
  ));

alter table public.stores drop constraint if exists stores_billing_cycle_check;
alter table public.stores add constraint stores_billing_cycle_check
  check (billing_cycle is null or billing_cycle in ('monthly','annual'));

create or replace function public.approve_business_registration(
  p_store_id uuid,
  p_plan text default 'standard',
  p_billing_cycle text default null
)
returns table (store_id uuid, plan text, plan_status text, ecosystem_status text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store public.stores%rowtype;
  v_old_plan text;
  v_old_status text;
begin
  if not public.is_ntw_master() then
    raise exception 'Solo la cuenta maestra puede aprobar registros';
  end if;
  if p_plan not in ('standard','pro') then
    raise exception 'Plan no válido';
  end if;
  if p_plan = 'pro' and p_billing_cycle not in ('monthly','annual') then
    raise exception 'Selecciona facturación mensual o anual';
  end if;

  select * into v_store from public.stores where id=p_store_id for update;
  if v_store.id is null then raise exception 'Negocio no encontrado'; end if;
  v_old_plan := v_store.plan;
  v_old_status := v_store.plan_status;

  update public.stores
  set ecosystem_status='active',
      active=true,
      approved_at=coalesce(approved_at,now()),
      approved_by=auth.uid(),
      requested_plan=p_plan,
      plan=p_plan,
      billing_cycle=case when p_plan='pro' then p_billing_cycle else null end,
      plan_status='active',
      plan_expires_at=case
        when p_plan='pro' then coalesce(plan_expires_at,now() + interval '1 year')
        else null
      end,
      current_period_end=case
        when p_plan='pro' then coalesce(current_period_end,now() + interval '1 year')
        else null
      end,
      subscription_updated_at=now()
  where id=p_store_id
  returning * into v_store;

  insert into public.store_subscription_events (
    store_id,event_type,previous_plan,new_plan,previous_status,new_status,billing_cycle,payment_provider_ref,payload,created_by
  ) values (
    p_store_id,'business_registration_approved',v_old_plan,p_plan,
    v_old_status,'active',case when p_plan='pro' then p_billing_cycle else null end,'',
    jsonb_build_object('approved_by',auth.uid()),auth.uid()
  );

  return query select v_store.id,v_store.plan,v_store.plan_status,v_store.ecosystem_status;
end;
$$;

revoke all on function public.approve_business_registration(uuid,text,text) from public,anon,authenticated;
grant execute on function public.approve_business_registration(uuid,text,text) to authenticated;

create or replace function public.mark_business_payment_pending_approval(
  p_store_id uuid,
  p_payment_reference text default '',
  p_payload jsonb default '{}'::jsonb
)
returns table (store_id uuid, plan_status text, payment_provider_ref text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store public.stores%rowtype;
begin
  if not public.is_ntw_master() then
    raise exception 'Solo la cuenta maestra puede conciliar pagos';
  end if;
  select * into v_store from public.stores where id=p_store_id for update;
  if v_store.id is null then raise exception 'Negocio no encontrado'; end if;
  if v_store.requested_plan is distinct from 'pro' then
    raise exception 'La tienda no tiene solicitud Pro';
  end if;

  update public.stores
  set plan_status='pending_approval',
      payment_provider_ref=left(trim(coalesce(p_payment_reference,'')),255),
      subscription_updated_at=now()
  where id=p_store_id
  returning * into v_store;

  insert into public.store_subscription_events (
    store_id,event_type,previous_plan,new_plan,previous_status,new_status,billing_cycle,
    payment_provider_ref,payload,created_by
  ) values (
    p_store_id,'payment_confirmed_pending_admin_approval','pro','pro',
    'pending_payment','pending_approval',v_store.billing_cycle,
    v_store.payment_provider_ref,coalesce(p_payload,'{}'::jsonb),auth.uid()
  );

  return query select v_store.id,v_store.plan_status,v_store.payment_provider_ref;
end;
$$;

revoke all on function public.mark_business_payment_pending_approval(uuid,text,jsonb) from public,anon;
grant execute on function public.mark_business_payment_pending_approval(uuid,text,jsonb) to authenticated;

notify pgrst, 'reload schema';
