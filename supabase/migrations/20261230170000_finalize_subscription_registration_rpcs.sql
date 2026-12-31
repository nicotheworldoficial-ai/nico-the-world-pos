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

alter table public.stores drop constraint if exists stores_payment_provider_check;
alter table public.stores add constraint stores_payment_provider_check
  check (payment_provider in ('manual','stripe','bold','wompi','mercado_pago','manual_qr'));

alter table public.stores
  add column if not exists was_pro boolean not null default false;

alter table public.customers
  add column if not exists customer_kind text not null default 'final'
    check (customer_kind in ('final','empresa'));

update public.platform_subscription_settings
set monthly_price=49000,
    annual_price=210000,
    updated_at=now()
where id=true;

create table if not exists public.store_subscription_events (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  event_type text not null,
  previous_plan text,
  new_plan text,
  previous_status text,
  new_status text,
  billing_cycle text,
  payment_provider_ref text not null default '',
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id)
);

create index if not exists store_subscription_events_store_created_idx
  on public.store_subscription_events(store_id,created_at desc);

alter table public.store_subscription_events enable row level security;
drop policy if exists store_subscription_events_admin_select on public.store_subscription_events;
create policy store_subscription_events_admin_select
on public.store_subscription_events for select to authenticated
using (public.is_store_admin(store_id));

revoke all on public.store_subscription_events from public, anon, authenticated;
grant select,insert on public.store_subscription_events to authenticated;

create table if not exists public.subscription_payment_events (
  id uuid primary key default gen_random_uuid(),
  event_id text not null,
  store_id uuid not null references public.stores(id) on delete cascade,
  provider text not null check (provider in ('wompi','bold','mercado_pago','manual_qr')),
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

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values (
  'subscription-registration-vouchers',
  'subscription-registration-vouchers',
  false,
  10485760,
  array['image/jpeg','image/png','image/webp','application/pdf']
)
on conflict (id) do update set
  public=false,
  file_size_limit=excluded.file_size_limit,
  allowed_mime_types=excluded.allowed_mime_types;

create table if not exists public.subscription_registration_vouchers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  storage_path text not null,
  original_name text not null default '',
  mime_type text not null default '',
  file_hash text not null default '',
  reference text not null default '',
  status text not null default 'pending_approval'
    check (status in ('pending_approval','approved','rejected')),
  uploaded_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz
);

create index if not exists subscription_registration_vouchers_store_status_idx
  on public.subscription_registration_vouchers(store_id,status,created_at desc);

alter table public.subscription_registration_vouchers enable row level security;
drop policy if exists subscription_registration_vouchers_owner_insert on public.subscription_registration_vouchers;
create policy subscription_registration_vouchers_owner_insert
on public.subscription_registration_vouchers for insert to authenticated
with check (
  uploaded_by=auth.uid()
  and public.is_store_admin(store_id)
);
drop policy if exists subscription_registration_vouchers_owner_read on public.subscription_registration_vouchers;
create policy subscription_registration_vouchers_owner_read
on public.subscription_registration_vouchers for select to authenticated
using (public.is_store_admin(store_id));
drop policy if exists subscription_registration_vouchers_master_update on public.subscription_registration_vouchers;
create policy subscription_registration_vouchers_master_update
on public.subscription_registration_vouchers for update to authenticated
using (public.is_ntw_master())
with check (public.is_ntw_master());

drop policy if exists subscription_registration_vouchers_object_insert on storage.objects;
create policy subscription_registration_vouchers_object_insert
on storage.objects for insert to authenticated
with check (
  bucket_id='subscription-registration-vouchers'
  and exists (
    select 1 from public.store_members member
    where member.store_id::text=(storage.foldername(name))[1]
      and member.user_id=auth.uid()
      and member.role in ('owner','admin')
  )
);
drop policy if exists subscription_registration_vouchers_object_read on storage.objects;
create policy subscription_registration_vouchers_object_read
on storage.objects for select to authenticated
using (
  bucket_id='subscription-registration-vouchers'
  and (
    public.is_ntw_master()
    or exists (
      select 1 from public.store_members member
      where member.store_id::text=(storage.foldername(name))[1]
        and member.user_id=auth.uid()
    )
  )
);

revoke all on public.subscription_registration_vouchers from public,anon,authenticated;
grant select,insert,update on public.subscription_registration_vouchers to authenticated;

alter table public.subscription_payment_events enable row level security;
revoke all on public.subscription_payment_events from public, anon;
grant select on public.subscription_payment_events to authenticated;

drop policy if exists subscription_payment_events_master_read on public.subscription_payment_events;
create policy subscription_payment_events_master_read
on public.subscription_payment_events for select to authenticated
using (public.is_ntw_master());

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

  select * into v_store
  from public.stores
  where id=p_store_id
  for update;
  if v_store.id is null then raise exception 'Negocio no encontrado'; end if;
  v_old_plan := v_store.plan;
  v_old_status := v_store.plan_status;
  if v_store.requested_plan is distinct from p_plan then
    raise exception 'El plan aprobado no coincide con la solicitud';
  end if;
  if p_plan = 'pro' and v_store.plan_status is distinct from 'pending_approval' then
    raise exception 'La solicitud Pro debe estar en pending_approval';
  end if;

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
    store_id,event_type,previous_plan,new_plan,previous_status,new_status,billing_cycle,
    payment_provider_ref,payload,created_by
  ) values (
    p_store_id,'business_registration_approved',
    v_old_plan,p_plan,
    v_old_status,'active',
    case when p_plan='pro' then p_billing_cycle else null end,
    v_store.payment_provider_ref,
    jsonb_build_object('approved_by',auth.uid(),'source','manual_master_approval'),
    auth.uid()
  );

  return query select v_store.id,v_store.plan,v_store.plan_status,v_store.ecosystem_status;
end;
$$;

revoke all on function public.approve_business_registration(uuid,text,text) from public,anon,authenticated;
grant execute on function public.approve_business_registration(uuid,text,text) to authenticated;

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
    return query select p_event_id,'reconciled',true;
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

create or replace function public.register_manual_qr_subscription_request(
  p_store_id uuid,
  p_payment_reference text default ''
)
returns table (store_id uuid, plan_status text, payment_provider text, payment_provider_ref text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store public.stores%rowtype;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if not public.is_store_admin(p_store_id) then raise exception 'Solo el propietario puede registrar el comprobante'; end if;
  select * into v_store
  from public.stores
  where id=p_store_id
  for update;
  if v_store.id is null then raise exception 'Tienda no encontrada'; end if;
  if v_store.requested_plan is distinct from 'pro' then raise exception 'La tienda no tiene solicitud Pro'; end if;
  update public.stores
  set plan_status='pending_approval',
      payment_provider='manual_qr',
      payment_provider_ref=left(trim(coalesce(p_payment_reference,'')),255),
      subscription_updated_at=now()
  where id=p_store_id
  returning * into v_store;
  insert into public.store_subscription_events (
    store_id,event_type,previous_plan,new_plan,previous_status,new_status,billing_cycle,
    payment_provider_ref,payload,created_by
  ) values (
    p_store_id,'manual_qr_submission','pro','pro',
    'pending_payment','pending_approval',v_store.billing_cycle,
    v_store.payment_provider_ref,
    jsonb_build_object('provider','manual_qr','payment_reference',v_store.payment_provider_ref),
    auth.uid()
  );
  return query select v_store.id,v_store.plan_status,v_store.payment_provider,v_store.payment_provider_ref;
end;
$$;

revoke all on function public.register_manual_qr_subscription_request(uuid,text) from public,anon;
grant execute on function public.register_manual_qr_subscription_request(uuid,text) to authenticated;

drop function if exists public.get_ecosystem_registration_queue();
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
  active_member_count bigint,
  owner_email text,
  was_pro boolean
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
  if not public.is_ntw_master() then return; end if;
  select id into v_owner_store_id
  from public.stores
  where slug='nico-the-world';
  return query
  select child.id,child.slug,child.name,child.ecosystem_status,
    child.requested_plan,child.plan_status,child.billing_cycle,
    child.payment_provider,child.payment_provider_ref,
    child.plan,child.plan_expires_at,child.approved_at,
    (select count(*) from public.store_members m where m.store_id=child.id),
    (select u.email
      from public.store_members m
      join auth.users u on u.id=m.user_id
      where m.store_id=child.id and m.role='owner'
      order by m.created_at asc limit 1),
    child.was_pro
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
      plan='standard',
      was_pro=true,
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

create or replace function public.expire_pro_memberships()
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
    raise exception 'Solo la cuenta maestra puede expirar membresías';
  end if;
  update public.stores
  set plan='standard',
      plan_status='inactive',
      was_pro=true,
      subscription_updated_at=now()
  where plan='pro'
    and plan_expires_at is not null
    and plan_expires_at < now();
  get diagnostics v_count=row_count;
  return v_count;
end;
$$;

revoke all on function public.expire_pro_memberships() from public,anon,authenticated;
grant execute on function public.expire_pro_memberships() to service_role;
grant execute on function public.expire_pro_memberships() to authenticated;

notify pgrst,'reload schema';
