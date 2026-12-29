alter table public.stores drop constraint if exists stores_payment_provider_check;
alter table public.stores add constraint stores_payment_provider_check
  check (payment_provider in ('manual','stripe','bold','wompi','mercado_pago'));

create table if not exists public.subscription_payment_events (
  id uuid primary key default gen_random_uuid(),
  event_id text not null,
  store_id uuid not null references public.stores(id) on delete cascade,
  provider text not null check (provider in ('wompi','bold','mercado_pago')),
  billing_cycle text not null check (billing_cycle in ('monthly','annual')),
  payment_reference text not null default '',
  amount_cop numeric(14,2) not null check (amount_cop >= 0),
  status text not null default 'pending'
    check (status in ('pending','reconciled','failed','expired')),
  raw_payload_hash text not null,
  received_at timestamptz not null default now(),
  reconciled_at timestamptz,
  updated_at timestamptz not null default now(),
  unique(event_id)
);

create index if not exists subscription_payment_events_store_status_idx
  on public.subscription_payment_events(store_id,status,received_at desc);
create index if not exists subscription_payment_events_reference_idx
  on public.subscription_payment_events(payment_reference,received_at desc);

alter table public.subscription_payment_events enable row level security;
revoke all on public.subscription_payment_events from public, anon;
grant select on public.subscription_payment_events to authenticated;

drop policy if exists subscription_payment_events_master_read on public.subscription_payment_events;
create policy subscription_payment_events_master_read
on public.subscription_payment_events for select to authenticated
using (public.is_ntw_master());

create or replace function public.register_subscription_payment_event(
  p_store_id uuid,
  p_provider text,
  p_billing_cycle text,
  p_amount_cop numeric,
  p_event_id text,
  p_payment_reference text default '',
  p_raw_payload_hash text default ''
)
returns table (event_id text, status text, duplicate boolean)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store public.stores%rowtype;
  v_event_id uuid;
  v_duplicate boolean := false;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'Solo el webhook autorizado puede registrar conciliaciones';
  end if;
  if p_provider not in ('wompi','bold','mercado_pago') then
    raise exception 'Proveedor de pago no válido';
  end if;
  if p_billing_cycle not in ('monthly','annual') then
    raise exception 'Ciclo de facturación no válido';
  end if;
  if nullif(trim(coalesce(p_event_id,'')),'') is null then
    raise exception 'event_id es obligatorio';
  end if;

  select * into v_store
  from public.stores
  where id=p_store_id
  for update;
  if v_store.id is null then raise exception 'Solicitud de tienda no encontrada'; end if;
  if v_store.requested_plan is distinct from 'pro' then
    raise exception 'La tienda no tiene solicitud Pro';
  end if;
  if v_store.plan_status not in ('pending_payment','pending_approval') then
    return query select p_event_id,'ignored',true;
    return;
  end if;

  insert into public.subscription_payment_events (
    event_id,store_id,provider,billing_cycle,payment_reference,
    amount_cop,status,raw_payload_hash,reconciled_at
  ) values (
    p_event_id,p_store_id,p_provider,p_billing_cycle,left(trim(coalesce(p_payment_reference,'')),255),
    greatest(coalesce(p_amount_cop,0),0),'reconciled',
    left(trim(coalesce(p_raw_payload_hash,'')),128),now()
  )
  on conflict (event_id) do nothing
  returning id into v_event_id;

  if v_event_id is null then
    v_duplicate := true;
    return query select p_event_id,'reconciled',v_duplicate;
    return;
  end if;

  update public.stores
  set plan_status='pending_approval',
      payment_provider=p_provider,
      payment_provider_ref=left(trim(coalesce(p_payment_reference,'')),255),
      billing_cycle=p_billing_cycle,
      subscription_updated_at=now()
  where id=p_store_id;

  insert into public.store_subscription_events (
    store_id,event_type,previous_plan,new_plan,previous_status,new_status,billing_cycle,
    payment_provider_ref,payload,created_by
  ) values (
    p_store_id,'payment_reconciled_pending_admin_approval','pro','pro',
    'pending_payment','pending_approval',p_billing_cycle,
    left(trim(coalesce(p_payment_reference,'')),255),
    jsonb_build_object('event_id',p_event_id,'provider',p_provider,'amount_cop',p_amount_cop),
    null
  );

  return query select p_event_id,'pending_approval',false;
end;
$$;

revoke all on function public.register_subscription_payment_event(uuid,text,text,numeric,text,text,text)
  from public,anon,authenticated;
grant execute on function public.register_subscription_payment_event(uuid,text,text,numeric,text,text,text)
  to service_role;

create or replace function public.get_ecosystem_registration_queue()
returns table (
  store_id uuid,
  store_slug text,
  store_name text,
  ecosystem_status text,
  requested_plan text,
  plan_status text,
  billing_cycle text,
  payment_provider text,
  payment_provider_ref text,
  plan text,
  plan_expires_at timestamptz,
  approved_at timestamptz,
  active_member_count bigint
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_owner_store_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if public.is_ntw_master() then
    select id into v_owner_store_id from public.stores where slug='nico-the-world';
  else
    return;
  end if;
  return query
  select child.id,child.slug,child.name,child.ecosystem_status,
    child.requested_plan,child.plan_status,child.billing_cycle,
    child.payment_provider,child.payment_provider_ref,
    child.plan,child.plan_expires_at,child.approved_at,
    (select count(*) from public.store_members m where m.store_id=child.id)
  from public.stores child
  where child.ecosystem_parent_store_id=v_owner_store_id
  order by child.created_at desc;
end;
$$;

revoke all on function public.get_ecosystem_registration_queue() from public,anon;
grant execute on function public.get_ecosystem_registration_queue() to authenticated;

create or replace function public.expire_pending_subscription_payments(p_older_than_hours integer default 48)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_count bigint;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
    and not public.is_ntw_master() then
    raise exception 'Solo la conciliación autorizada puede expirar solicitudes';
  end if;
  update public.stores
  set plan_status='cancelled',
      subscription_updated_at=now()
  where requested_plan='pro'
    and plan_status='pending_payment'
    and subscription_updated_at < now() - make_interval(hours=greatest(p_older_than_hours,1));
  get diagnostics v_count=row_count;
  return v_count;
end;
$$;

revoke all on function public.expire_pending_subscription_payments(integer) from public,anon,authenticated;
grant execute on function public.expire_pending_subscription_payments(integer) to service_role;
grant execute on function public.expire_pending_subscription_payments(integer) to authenticated;

comment on table public.subscription_payment_events is
'Vault keys: WOMPI_WEBHOOK_SECRET, BOLD_WEBHOOK_SECRET, MP_WEBHOOK_SECRET. Deploy Edge Function pro-subscription-webhook. pg_cron example: select cron.schedule(''expire-pro-payment-intents'',''*/30 * * * *'', $$select public.expire_pending_subscription_payments(48);$$);';

notify pgrst, 'reload schema';
