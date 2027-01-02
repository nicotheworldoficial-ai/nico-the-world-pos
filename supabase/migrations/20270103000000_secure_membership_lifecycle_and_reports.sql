begin;

alter table public.stores
  drop constraint if exists stores_plan_status_check,
  add constraint stores_plan_status_check
    check (plan_status is null or plan_status in (
      'standard', 'trial', 'active', 'grace', 'past_due', 'cancelled',
      'inactive', 'expired', 'pending_payment', 'pending_approval'
    ));

create table if not exists public.pro_account_reports (
  report_id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  reporter_store_id uuid not null references public.stores(id) on delete cascade,
  origin_store_id uuid references public.stores(id) on delete set null,
  company_name_snapshot text not null,
  owner_email_snapshot text not null default '',
  plan_status_snapshot text not null,
  billing_cycle_snapshot text,
  requested_action text not null check (requested_action in ('review', 'suspension', 'deletion')),
  reason text not null check (char_length(reason) between 10 and 1000),
  status text not null default 'open' check (status in ('open', 'reviewing', 'resolved')),
  resolution_note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id)
);

create unique index if not exists pro_account_reports_one_open_per_pair
  on public.pro_account_reports(store_id, reporter_store_id)
  where status in ('open', 'reviewing');
create index if not exists pro_account_reports_status_created_idx
  on public.pro_account_reports(status, created_at desc);
alter table public.pro_account_reports enable row level security;
revoke all on public.pro_account_reports from public, anon, authenticated;

comment on column public.stores.public_home_content is
  'Configuración pública por tienda. El carrusel de registro y QR Pro se editan solo desde nico-the-world; la temporada y marca son locales.';

create or replace function public.get_store_registered_companies()
returns table (
  store_id uuid,
  store_slug text,
  store_name text,
  registration_source_store_id uuid,
  registration_source_store_slug text,
  ecosystem_status text,
  requested_plan text,
  plan_status text,
  billing_cycle text,
  plan text,
  plan_expires_at timestamptz,
  approved_at timestamptz,
  owner_email text,
  was_pro boolean,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid;
  v_manager_store_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select id into v_root_store_id from public.stores where slug = 'nico-the-world';
  if v_root_store_id is null then raise exception 'No está configurada la cuenta maestra'; end if;
  if public.is_ntw_master() then
    perform public.require_ntw_master_store_id();
    v_manager_store_id := v_root_store_id;
  else
    select pref.active_store_id into v_manager_store_id
    from public.account_preferences pref
    where pref.user_id = auth.uid();
    if v_manager_store_id is null or not public.is_store_admin(v_manager_store_id) then
      raise exception 'Selecciona una tienda administrada por esta cuenta';
    end if;
  end if;

  return query
  select child.id,
         child.slug,
         child.name,
         child.registration_source_store_id,
         source.slug,
         child.ecosystem_status,
         child.requested_plan,
         child.plan_status,
         child.billing_cycle,
         child.plan,
         child.plan_expires_at,
         child.approved_at,
         owner_user.email::text,
         coalesce(child.was_pro, false),
         child.created_at
  from public.stores child
  left join public.stores source on source.id = child.registration_source_store_id
  left join lateral (
    select account.email
    from public.store_members member
    join auth.users account on account.id = member.user_id
    where member.store_id = child.id and member.role = 'owner'
    order by member.created_at
    limit 1
  ) owner_user on true
  where child.registration_source_store_id = v_manager_store_id
    and child.ecosystem_parent_store_id = v_root_store_id
    and child.id <> v_root_store_id
  order by child.created_at desc, child.id;
end;
$$;

revoke all on function public.get_store_registered_companies() from public, anon;
grant execute on function public.get_store_registered_companies() to authenticated;

create or replace function public.set_store_ecosystem_status(
  p_store_id uuid,
  p_status text,
  p_reason text default ''
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid;
  v_manager_store_id uuid;
  v_store public.stores%rowtype;
  v_has_pro_benefits boolean;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_status is null or p_status not in ('active', 'suspended', 'deleted') then
    raise exception 'Estado de ecosistema no válido';
  end if;
  select id into v_root_store_id from public.stores where slug = 'nico-the-world';
  if v_root_store_id is null then raise exception 'No está configurada la cuenta maestra'; end if;
  if public.is_ntw_master() then
    perform public.require_ntw_master_store_id();
    v_manager_store_id := v_root_store_id;
  else
    select pref.active_store_id into v_manager_store_id
    from public.account_preferences pref
    where pref.user_id = auth.uid();
    if v_manager_store_id is null or not public.is_store_admin(v_manager_store_id) then
      raise exception 'Selecciona una tienda administrada por esta cuenta';
    end if;
  end if;

  select child.* into v_store
  from public.stores child
  where child.id = p_store_id
    and child.registration_source_store_id = v_manager_store_id
    and child.ecosystem_parent_store_id = v_root_store_id
    and child.id <> v_root_store_id
  for update;
  if not found then raise exception 'La empresa no está registrada desde el enlace de esta tienda'; end if;

  v_has_pro_benefits :=
    (v_store.plan = 'pro' and v_store.plan_status in ('active', 'grace', 'past_due')
      and (v_store.plan_expires_at is null or v_store.plan_expires_at > now()))
    or (v_store.plan_status = 'inactive' and v_store.was_pro
      and v_store.plan_expires_at is not null and v_store.plan_expires_at > now())
    or (v_store.requested_plan = 'pro' and v_store.plan_status in ('pending_payment', 'pending_approval'));
  if v_has_pro_benefits and not public.is_ntw_master() then
    raise exception 'La cuenta tiene beneficios o una solicitud Pro vigente; reporta el caso a la cuenta padre.';
  end if;

  perform set_config('ntw.lifecycle_rpc', 'true', true);
  update public.stores
  set ecosystem_status = p_status,
      approved_at = case when p_status = 'active' then coalesce(approved_at, now()) else approved_at end,
      approved_by = case when p_status = 'active' then auth.uid() else approved_by end,
      suspended_at = case when p_status = 'suspended' then now() else null end,
      deleted_at = case when p_status = 'deleted' then now() else null end,
      deleted_by = case when p_status = 'deleted' then auth.uid() else null end,
      active = (p_status = 'active')
  where id = v_store.id;

  insert into public.ecosystem_lifecycle (
    store_id, previous_status, new_status, reason, actor_user_id
  ) values (
    v_store.id, v_store.ecosystem_status, p_status, left(coalesce(p_reason, ''), 1000), auth.uid()
  );

  insert into public.ecosystem_notifications (
    recipient_store_id, subject_store_id, notification_type, payload
  ) values (
    v_manager_store_id, v_store.id, 'business_status_changed',
    jsonb_build_object('store_slug', v_store.slug, 'status', p_status)
  );
end;
$$;

revoke all on function public.set_store_ecosystem_status(uuid, text, text) from public, anon;
grant execute on function public.set_store_ecosystem_status(uuid, text, text) to authenticated;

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
    and not public.is_ntw_master()
    and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'Solo la conciliación autorizada puede expirar membresías';
  end if;
  perform set_config('ntw.subscription_expiration_rpc', 'true', true);
  update public.stores
  set plan = 'standard',
      plan_status = 'expired',
      was_pro = true,
      subscription_updated_at = now()
  where plan = 'pro'
    and plan_expires_at is not null
    and plan_expires_at <= now()
    and plan_status in ('active', 'grace', 'past_due');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.expire_pro_memberships() from public, anon, authenticated;
grant execute on function public.expire_pro_memberships() to service_role;

create or replace function public.set_master_membership_status(
  p_store_id uuid,
  p_active boolean
)
returns table (
  store_id uuid,
  company_name text,
  plan text,
  plan_status text,
  plan_expires_at timestamptz,
  current_period_end timestamptz,
  was_pro boolean
)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid := public.require_ntw_master_store_id();
  v_store public.stores%rowtype;
  v_was_pro boolean;
  v_expires_at timestamptz;
  v_period_end timestamptz;
  v_old_plan text;
  v_old_status text;
begin
  if p_active is null then raise exception 'Indica si la membresía debe activarse o desactivarse'; end if;
  select * into v_store
  from public.stores
  where id = p_store_id and ecosystem_parent_store_id = v_root_store_id
  for update;
  if not found then raise exception 'Cuenta de membresía no encontrada'; end if;
  if v_store.ecosystem_status = 'deleted' and p_active then
    raise exception 'No se puede activar una cuenta eliminada';
  end if;

  v_was_pro := coalesce(v_store.was_pro, false) or coalesce(v_store.plan = 'pro', false);
  if p_active then
    if v_store.billing_cycle is null or v_store.billing_cycle not in ('monthly', 'annual') then
      raise exception 'La solicitud no tiene un ciclo de facturación válido';
    end if;
    if not v_was_pro and coalesce(v_store.requested_plan, '') <> 'pro' then
      raise exception 'La cuenta no tiene historial ni solicitud Pro';
    end if;
    if coalesce(v_store.plan_status, '') not in ('pending_approval', 'inactive') then
      raise exception 'La solicitud debe estar aprobada y con pago verificado antes de activar Pro';
    end if;
    if v_store.plan_status = 'inactive'
      and (not v_store.was_pro or v_store.plan_expires_at is null or v_store.plan_expires_at <= now()) then
      raise exception 'La membresía anterior venció; se requiere una nueva solicitud de pago';
    end if;
    if v_store.subscription_payment_provider = 'manual_qr'
      and not exists (
        select 1 from public.subscription_registration_vouchers voucher
        where voucher.store_id = v_store.id
          and voucher.status = 'approved'
          and (
            (
              nullif(trim(coalesce(v_store.payment_provider_ref, '')), '') is not null
              and voucher.reference = trim(v_store.payment_provider_ref)
            )
            or (
              nullif(trim(coalesce(v_store.payment_provider_ref, '')), '') is null
              and v_store.subscription_updated_at is not null
              and voucher.created_at >= v_store.subscription_updated_at
            )
          )
      ) then
      raise exception 'Aprueba primero el comprobante QR de esta cuenta';
    end if;
    if v_store.subscription_payment_provider in ('wompi', 'bold', 'mercado_pago')
      and not exists (
        select 1
        from public.subscription_payment_events payment
        where payment.store_id = v_store.id
          and payment.provider = v_store.subscription_payment_provider
          and payment.payment_reference = v_store.payment_provider_ref
          and payment.billing_cycle = v_store.billing_cycle
          and payment.status = 'reconciled'
          and payment.amount_cop = case
            when v_store.billing_cycle = 'monthly' then 49000
            when v_store.billing_cycle = 'annual' then 210000
            else -1
          end
      ) then
      raise exception 'No hay un pago conciliado para esta referencia, ciclo y monto';
    end if;
    if coalesce(v_store.subscription_payment_provider, '') not in ('manual_qr', 'wompi', 'bold', 'mercado_pago') then
      raise exception 'La solicitud no tiene un comprobante o pago conciliado';
    end if;
  elsif coalesce(v_store.plan, '') <> 'pro'
    or coalesce(v_store.plan_status, '') not in ('active', 'grace', 'past_due')
    or (v_store.plan_expires_at is not null and v_store.plan_expires_at <= now()) then
    raise exception 'Solo se puede desactivar una membresía Pro vigente';
  end if;

  v_old_plan := v_store.plan;
  v_old_status := v_store.plan_status;
  perform set_config('ntw.subscription_rpc', 'true', true);
  if p_active then
    v_expires_at := case
      when v_store.plan_status = 'inactive' then v_store.plan_expires_at
      else greatest(coalesce(v_store.plan_expires_at, now()), now())
        + case when v_store.billing_cycle = 'monthly'
          then interval '1 month' else interval '1 year' end
    end;
    v_period_end := v_expires_at;
    update public.stores
    set plan = 'pro',
        plan_status = 'active',
        plan_expires_at = v_expires_at,
        current_period_end = v_period_end,
        was_pro = true,
        subscription_updated_at = now()
    where id = v_store.id
    returning * into v_store;
  else
    update public.stores
    set plan = 'standard',
        plan_status = 'inactive',
        was_pro = v_was_pro,
        subscription_updated_at = now()
    where id = v_store.id
    returning * into v_store;
  end if;

  insert into public.store_subscription_events (
    store_id, event_type, previous_plan, new_plan, previous_status, new_status,
    billing_cycle, payment_provider_ref, payload, created_by
  ) values (
    v_store.id,
    case when p_active then 'master_membership_activated' else 'master_membership_deactivated' end,
    v_old_plan, v_store.plan, v_old_status, v_store.plan_status,
    v_store.billing_cycle, v_store.payment_provider_ref,
    jsonb_build_object('source', 'master_membership_rpc', 'was_pro', v_store.was_pro),
    auth.uid()
  );
  return query select v_store.id, v_store.name, v_store.plan, v_store.plan_status,
    v_store.plan_expires_at, v_store.current_period_end, v_store.was_pro;
end;
$$;

create or replace function public.expire_pending_subscription_payments(
  p_older_than_hours integer default 48
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_count bigint;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
    and not public.is_ntw_master()
    and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'Solo la conciliación autorizada puede expirar solicitudes';
  end if;

  perform set_config('ntw.subscription_expiration_rpc', 'true', true);
  update public.stores
  set plan_status = 'cancelled',
      plan = 'standard',
      was_pro = was_pro or plan = 'pro',
      subscription_updated_at = now()
  where requested_plan = 'pro'
    and plan_status = 'pending_payment'
    and subscription_updated_at < now() - make_interval(hours => greatest(p_older_than_hours, 1));
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.set_master_membership_status(uuid, boolean) from public, anon;
grant execute on function public.set_master_membership_status(uuid, boolean) to authenticated;

create or replace function public.get_master_memberships()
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
  voucher_status text,
  ecosystem_status text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid := public.require_ntw_master_store_id();
begin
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
         voucher.status::text,
         child.ecosystem_status
  from public.stores child
  left join lateral (
    select account.email
    from public.store_members member
    join auth.users account on account.id = member.user_id
    where member.store_id = child.id and member.role = 'owner'
    order by member.created_at
    limit 1
  ) owner_user on true
  left join lateral (
    select event.status
    from public.subscription_payment_events event
    where event.store_id = child.id
      and event.payment_reference = child.payment_provider_ref
      and nullif(trim(coalesce(child.payment_provider_ref, '')), '') is not null
    order by event.received_at desc
    limit 1
  ) payment_event on true
  left join lateral (
    select registration_voucher.status
    from public.subscription_registration_vouchers registration_voucher
    where registration_voucher.store_id = child.id
      and registration_voucher.status in ('pending_approval', 'approved', 'rejected')
      and (
        (
          nullif(trim(coalesce(child.payment_provider_ref, '')), '') is not null
          and registration_voucher.reference = trim(child.payment_provider_ref)
        )
        or (
          nullif(trim(coalesce(child.payment_provider_ref, '')), '') is null
          and child.subscription_updated_at is not null
          and registration_voucher.created_at >= child.subscription_updated_at
        )
      )
    order by registration_voucher.created_at desc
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

create or replace function public.start_store_pro_membership_request(
  p_billing_cycle text,
  p_payment_provider text,
  p_payment_reference text default ''
)
returns table (store_id uuid, plan_status text, payment_provider text, billing_cycle text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_store public.stores%rowtype;
  v_new_status text;
  v_old_status text;
  v_old_plan text;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if public.is_ntw_master() then raise exception 'La cuenta padre no solicita una membresía Pro para sí misma'; end if;
  if p_billing_cycle is null or p_billing_cycle not in ('monthly', 'annual') then
    raise exception 'Ciclo de facturación no válido';
  end if;
  if p_payment_provider is null or p_payment_provider not in ('manual_qr', 'wompi') then
    raise exception 'Medio de pago Pro no válido';
  end if;
  select pref.active_store_id into v_store_id
  from public.account_preferences pref where pref.user_id = auth.uid();
  if v_store_id is null or not public.is_store_admin(v_store_id) then
    raise exception 'Selecciona una tienda administrada por esta cuenta';
  end if;
  select * into v_store from public.stores where id = v_store_id for update;
  if not found or v_store.ecosystem_status in ('suspended', 'deleted') then
    raise exception 'La tienda no está disponible para solicitar Pro';
  end if;

  if v_store.requested_plan = 'pro' and v_store.plan_status = 'pending_payment'
    and v_store.subscription_payment_provider = 'wompi' then
    if p_payment_provider <> 'wompi' or v_store.billing_cycle <> p_billing_cycle then
      raise exception 'Ya existe un checkout Wompi pendiente para otro ciclo; complétalo o espera su vencimiento';
    end if;
    return query select v_store.id, v_store.plan_status,
      v_store.subscription_payment_provider, v_store.billing_cycle;
    return;
  end if;

  if v_store.requested_plan = 'pro' and v_store.plan_status = 'pending_approval'
    and v_store.subscription_payment_provider = 'manual_qr'
    and not exists (
      select 1 from public.subscription_registration_vouchers voucher
      where voucher.store_id = v_store.id and voucher.status in ('pending_approval', 'approved')
    ) then
    if p_payment_provider <> 'manual_qr' or v_store.billing_cycle <> p_billing_cycle then
      raise exception 'Ya existe una solicitud manual pendiente para otro ciclo';
    end if;
    return query select v_store.id, v_store.plan_status,
      v_store.subscription_payment_provider, v_store.billing_cycle;
    return;
  end if;

  if v_store.plan = 'pro'
    and v_store.plan_status in ('active', 'grace', 'past_due')
    and (v_store.plan_expires_at is null or v_store.plan_expires_at > now()) then
    raise exception 'La membresía Pro todavía está vigente';
  end if;
  if v_store.plan_status = 'inactive' and v_store.was_pro
    and v_store.plan_expires_at is not null and v_store.plan_expires_at > now() then
    raise exception 'La vigencia Pro anterior continúa; solicita reactivación a la cuenta padre';
  end if;
  if v_store.plan_status is null
    or v_store.plan_status not in ('standard', 'expired', 'cancelled', 'inactive', 'active', 'grace', 'past_due') then
    raise exception 'La membresía no está disponible para una nueva solicitud';
  end if;

  v_old_status := v_store.plan_status;
  v_old_plan := v_store.plan;
  v_new_status := case when p_payment_provider = 'wompi' then 'pending_payment' else 'pending_approval' end;
  perform set_config('ntw.subscription_rpc', 'true', true);
  update public.stores
  set plan = 'standard',
      requested_plan = 'pro',
      plan_status = v_new_status,
      billing_cycle = p_billing_cycle,
      subscription_payment_provider = p_payment_provider,
      payment_provider_ref = case when p_payment_provider = 'manual_qr'
        then left(trim(coalesce(p_payment_reference, '')), 255) else '' end,
      was_pro = coalesce(was_pro, false) or plan = 'pro',
      subscription_updated_at = now()
  where id = v_store.id
  returning * into v_store;

  insert into public.store_subscription_events (
    store_id, event_type, previous_plan, new_plan, previous_status, new_status,
    billing_cycle, payment_provider_ref, payload, created_by
  ) values (
    v_store.id, 'membership_request_submitted', v_old_plan, v_store.plan,
    v_old_status, v_new_status, v_store.billing_cycle, v_store.payment_provider_ref,
    jsonb_build_object('provider', p_payment_provider), auth.uid()
  );
  return query select v_store.id, v_store.plan_status,
    v_store.subscription_payment_provider, v_store.billing_cycle;
end;
$$;

revoke all on function public.start_store_pro_membership_request(text, text, text) from public, anon;
grant execute on function public.start_store_pro_membership_request(text, text, text) to authenticated;

create or replace function public.submit_store_pro_report(
  p_store_id uuid,
  p_requested_action text,
  p_reason text
)
returns table (report_id uuid, status text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid;
  v_reporter_store_id uuid;
  v_store public.stores%rowtype;
  v_report_id uuid;
  v_status text;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if public.is_ntw_master() then raise exception 'La cuenta padre no puede reportarse a sí misma'; end if;
  if p_requested_action is null or p_requested_action not in ('review', 'suspension', 'deletion') then
    raise exception 'Tipo de solicitud no válido';
  end if;
  if char_length(trim(coalesce(p_reason, ''))) not between 10 and 1000 then
    raise exception 'Describe el motivo con entre 10 y 1000 caracteres';
  end if;
  select id into v_root_store_id from public.stores where slug = 'nico-the-world';
  select pref.active_store_id into v_reporter_store_id
  from public.account_preferences pref where pref.user_id = auth.uid();
  if v_root_store_id is null or v_reporter_store_id is null
    or not public.is_store_admin(v_reporter_store_id) then
    raise exception 'Selecciona una tienda administrada por esta cuenta';
  end if;

  select child.* into v_store
  from public.stores child
  where child.id = p_store_id
    and child.registration_source_store_id = v_reporter_store_id
    and child.ecosystem_parent_store_id = v_root_store_id
  for update;
  if not found then raise exception 'La empresa no pertenece al enlace de registro de esta tienda'; end if;
  if coalesce(v_store.plan, '') <> 'pro'
    or coalesce(v_store.plan_status, '') not in ('active', 'grace', 'past_due')
    or (v_store.plan_expires_at is not null and v_store.plan_expires_at <= now()) then
    raise exception 'Solo se pueden reportar empresas con beneficios Pro vigentes';
  end if;

  insert into public.pro_account_reports (
    store_id, reporter_store_id, origin_store_id, company_name_snapshot,
    owner_email_snapshot, plan_status_snapshot, billing_cycle_snapshot,
    requested_action, reason
  ) values (
    v_store.id, v_reporter_store_id, v_store.registration_source_store_id,
    v_store.name,
    coalesce((
      select account.email::text
      from public.store_members member
      join auth.users account on account.id = member.user_id
      where member.store_id = v_store.id and member.role = 'owner'
      order by member.created_at limit 1
    ), ''),
    v_store.plan_status, v_store.billing_cycle, p_requested_action, trim(p_reason)
  )
  on conflict (store_id, reporter_store_id) where status in ('open', 'reviewing')
  do update set updated_at = public.pro_account_reports.updated_at
  returning pro_account_reports.report_id, pro_account_reports.status
  into v_report_id, v_status;
  return query select v_report_id, v_status;
end;
$$;

revoke all on function public.submit_store_pro_report(uuid, text, text) from public, anon;
grant execute on function public.submit_store_pro_report(uuid, text, text) to authenticated;

create or replace function public.get_store_pro_report_statuses()
returns table (store_id uuid, status text)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_reporter_store_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  select pref.active_store_id into v_reporter_store_id
  from public.account_preferences pref where pref.user_id = auth.uid();
  if v_reporter_store_id is null or not public.is_store_admin(v_reporter_store_id) then
    raise exception 'Selecciona una tienda administrada por esta cuenta';
  end if;
  return query
  select report.store_id, report.status
  from public.pro_account_reports report
  where report.reporter_store_id = v_reporter_store_id
    and report.status in ('open', 'reviewing')
  order by report.created_at desc;
end;
$$;

revoke all on function public.get_store_pro_report_statuses() from public, anon;
grant execute on function public.get_store_pro_report_statuses() to authenticated;

create or replace function public.get_master_pro_reports()
returns table (
  report_id uuid,
  store_id uuid,
  store_slug text,
  company_name text,
  owner_email text,
  origin_store_slug text,
  requested_action text,
  reason text,
  plan_status text,
  billing_cycle text,
  status text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid := public.require_ntw_master_store_id();
begin
  return query
  select report.report_id,
         report.store_id,
         store.slug,
         report.company_name_snapshot,
         report.owner_email_snapshot,
         origin.slug,
         report.requested_action,
         report.reason,
         report.plan_status_snapshot,
         report.billing_cycle_snapshot,
         report.status,
         report.created_at
  from public.pro_account_reports report
  join public.stores store on store.id = report.store_id
  left join public.stores origin on origin.id = report.origin_store_id
  where store.ecosystem_parent_store_id = v_root_store_id
  order by report.created_at desc
  limit 500;
end;
$$;

revoke all on function public.get_master_pro_reports() from public, anon;
grant execute on function public.get_master_pro_reports() to authenticated;

create or replace function public.set_master_pro_report_status(
  p_report_id uuid,
  p_status text,
  p_resolution_note text default ''
)
returns table (report_id uuid, status text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid := public.require_ntw_master_store_id();
  v_report public.pro_account_reports%rowtype;
begin
  if p_status is null or p_status not in ('reviewing', 'resolved') then
    raise exception 'Estado de reporte no válido';
  end if;
  update public.pro_account_reports report
  set status = p_status,
      resolution_note = case when p_status = 'resolved'
        then left(trim(coalesce(p_resolution_note, '')), 1000) else '' end,
      reviewed_at = now(),
      reviewed_by = auth.uid(),
      updated_at = now()
  where report.report_id = p_report_id
    and report.status in ('open', 'reviewing')
    and exists (
      select 1 from public.stores store
      where store.id = report.store_id
        and store.ecosystem_parent_store_id = v_root_store_id
    )
  returning report.* into v_report;
  if not found then raise exception 'Reporte no encontrado o ya resuelto'; end if;
  return query select v_report.report_id, v_report.status;
end;
$$;

revoke all on function public.set_master_pro_report_status(uuid, text, text) from public, anon;
grant execute on function public.set_master_pro_report_status(uuid, text, text) to authenticated;

create or replace function public.get_master_subscription_events()
returns table (
  occurred_at timestamptz,
  store_id uuid,
  company_name text,
  owner_email text,
  event_type text,
  status text,
  billing_cycle text,
  payment_provider text,
  payment_reference text,
  amount_cop numeric,
  actor_email text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid := public.require_ntw_master_store_id();
begin
  return query
  select event.occurred_at, event.store_id, event.company_name, event.owner_email,
         event.event_type, event.status, event.billing_cycle, event.payment_provider,
         event.payment_reference, event.amount_cop, event.actor_email
  from (
    select payment.received_at as occurred_at,
           store.id as store_id,
           store.name::text as company_name,
           owner_user.email::text as owner_email,
           ('payment_' || payment.status)::text as event_type,
           payment.status::text as status,
           payment.billing_cycle::text as billing_cycle,
           payment.provider::text as payment_provider,
           payment.payment_reference::text as payment_reference,
           payment.amount_cop::numeric as amount_cop,
           null::text as actor_email
    from public.subscription_payment_events payment
    join public.stores store on store.id = payment.store_id
    left join lateral (
      select account.email
      from public.store_members member
      join auth.users account on account.id = member.user_id
      where member.store_id = store.id and member.role = 'owner'
      order by member.created_at limit 1
    ) owner_user on true
    where store.ecosystem_parent_store_id = v_root_store_id
    union all
    select subscription.created_at,
           store.id,
           store.name::text,
           owner_user.email::text,
           subscription.event_type::text,
           coalesce(subscription.new_status, subscription.previous_status, 'unknown')::text,
           subscription.billing_cycle::text,
           coalesce(store.subscription_payment_provider, 'manual')::text,
           subscription.payment_provider_ref::text,
           null::numeric,
           actor.email::text
    from public.store_subscription_events subscription
    join public.stores store on store.id = subscription.store_id
    left join lateral (
      select account.email
      from public.store_members member
      join auth.users account on account.id = member.user_id
      where member.store_id = store.id and member.role = 'owner'
      order by member.created_at limit 1
    ) owner_user on true
    left join auth.users actor on actor.id = subscription.created_by
    where store.ecosystem_parent_store_id = v_root_store_id
  ) event
  order by event.occurred_at desc
  limit 300;
end;
$$;

revoke all on function public.get_master_subscription_events() from public, anon;
grant execute on function public.get_master_subscription_events() to authenticated;

revoke all on function public.expire_pending_subscription_payments(integer) from public, anon, authenticated;
grant execute on function public.expire_pending_subscription_payments(integer) to service_role;

revoke all on function public.set_store_plan(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.set_store_plan(uuid, text, timestamptz) to service_role;

revoke insert on public.store_subscription_events from authenticated;

notify pgrst, 'reload schema';
commit;
