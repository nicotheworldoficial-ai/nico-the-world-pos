alter table public.stores
  add column if not exists subscription_payment_provider text not null default 'manual',
  add column if not exists registration_source_store_id uuid references public.stores(id) on delete set null;

update public.stores
set subscription_payment_provider = case
  when payment_provider in ('wompi', 'manual_qr', 'bold', 'mercado_pago') then payment_provider
  else 'manual'
end
where requested_plan = 'pro'
  and subscription_payment_provider = 'manual'
  and (
    plan_status in ('pending_payment', 'pending_approval', 'active', 'grace', 'past_due')
    or nullif(payment_provider_ref, '') is not null
  );

alter table public.stores
  drop constraint if exists stores_subscription_payment_provider_check;
alter table public.stores
  add constraint stores_subscription_payment_provider_check
  check (subscription_payment_provider in ('manual', 'manual_qr', 'wompi', 'bold', 'mercado_pago'));

create index if not exists stores_registration_source_store_idx
  on public.stores(registration_source_store_id);

create or replace function public.guard_store_subscription_updates()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_role text := current_setting('request.jwt.claim.role', true);
begin
  if row(
    new.plan, new.plan_expires_at, new.requested_plan, new.plan_status,
    new.billing_cycle, new.trial_ends_at, new.current_period_end,
    new.grace_until, new.subscription_payment_provider, new.payment_provider_ref,
    new.subscription_updated_at, new.was_pro
  ) is distinct from row(
    old.plan, old.plan_expires_at, old.requested_plan, old.plan_status,
    old.billing_cycle, old.trial_ends_at, old.current_period_end,
    old.grace_until, old.subscription_payment_provider, old.payment_provider_ref,
    old.subscription_updated_at, old.was_pro
  ) and v_role is distinct from 'service_role'
    and current_setting('ntw.subscription_rpc', true) is distinct from 'true'
    and current_setting('ntw.subscription_expiration_rpc', true) is distinct from 'true' then
    raise exception 'Los datos de suscripción solo pueden cambiar mediante los flujos autorizados';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_store_subscription_updates on public.stores;
create trigger guard_store_subscription_updates
before update on public.stores
for each row execute function public.guard_store_subscription_updates();

create or replace function public.guard_store_subscription_insert()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_role text := current_setting('request.jwt.claim.role', true);
begin
  if new.slug <> 'nico-the-world'
    and v_role is distinct from 'service_role'
    and (
      new.plan is distinct from 'standard'
      or new.requested_plan not in ('standard')
      or new.plan_status not in ('standard')
      or new.subscription_payment_provider is distinct from 'manual'
      or nullif(new.payment_provider_ref, '') is not null
      or new.was_pro
    ) then
    raise exception 'La creación de membresías Pro debe pasar por el registro y conciliación autorizados';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_store_subscription_insert on public.stores;
create trigger guard_store_subscription_insert
before insert on public.stores
for each row execute function public.guard_store_subscription_insert();

create or replace function public.capture_signup_parent()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_source_slug text := lower(trim(coalesce(new.raw_user_meta_data ->> 'parent_store_slug', '')));
  v_source_store_id uuid;
  v_root_store_id uuid;
begin
  select id into v_root_store_id
  from public.stores
  where slug = 'nico-the-world' and active and ecosystem_status = 'active';
  if v_root_store_id is null then
    raise exception 'No está disponible la cuenta maestra de NTW';
  end if;

  if v_source_slug = '' then
    v_source_store_id := v_root_store_id;
  else
    select id into v_source_store_id
    from public.stores
    where slug = v_source_slug
      and active
      and ecosystem_status = 'active'
      and (active_until is null or active_until > now());
    if v_source_store_id is null then
      raise exception 'El enlace de registro de origen no está disponible';
    end if;
  end if;

  perform set_config('ntw.signup_source_store_id', v_source_store_id::text, true);
  perform set_config('ntw.signup_parent_slug', 'nico-the-world', true);
  return new;
end;
$$;

create or replace function public.set_store_ecosystem_defaults()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid;
  v_source_store_id text := nullif(current_setting('ntw.signup_source_store_id', true), '');
begin
  if new.slug = 'nico-the-world' then
    new.ecosystem_status := 'active';
    new.active := true;
    new.ecosystem_parent_store_id := null;
    new.registration_source_store_id := null;
    return new;
  end if;

  select id into v_root_store_id
  from public.stores
  where slug = 'nico-the-world';
  if v_root_store_id is null then
    raise exception 'No está configurado el ecosistema raíz nico-the-world';
  end if;

  new.ecosystem_parent_store_id := v_root_store_id;
  new.registration_source_store_id := v_source_store_id::uuid;
  new.ecosystem_status := 'pending';
  new.activation_requested_at := now();
  new.active := false;
  return new;
end;
$$;

create or replace function public.guard_registration_source_store()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if new.registration_source_store_id is distinct from old.registration_source_store_id then
    raise exception 'La tienda de origen del registro no se puede cambiar';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_registration_source_store on public.stores;
create trigger guard_registration_source_store
before update on public.stores
for each row execute function public.guard_registration_source_store();

drop function if exists public.resolve_user_context();
create function public.resolve_user_context()
returns table (
  account_type text,
  active_store_id uuid,
  active_store_slug text,
  membership_role text,
  is_root boolean,
  plan text,
  plan_expires_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_account_type text;
  v_store_id uuid;
  v_role text;
  v_ecosystem_status text;
  v_store_active boolean;
  v_active_until timestamptz;
begin
  if v_user_id is null then
    raise exception 'Autenticación requerida';
  end if;
  select p.account_type into v_account_type
  from public.account_profiles p where p.user_id = v_user_id;

  if public.is_ntw_master() then
    select s.id into v_store_id from public.stores s where s.slug = 'nico-the-world';
    v_account_type := 'business';
  else
    select pref.active_store_id into v_store_id
    from public.account_preferences pref where pref.user_id = v_user_id;
    if v_store_id is null or not public.is_store_member(v_store_id) then
      select m.store_id into v_store_id
      from public.store_members m
      join public.stores s on s.id = m.store_id
      where m.user_id = v_user_id
        and s.ecosystem_status = 'active'
        and s.active
        and (s.active_until is null or s.active_until > now())
      order by m.created_at
      limit 1;
    end if;
    if v_store_id is null and v_account_type = 'business' then
      select m.store_id into v_store_id
      from public.store_members m
      where m.user_id = v_user_id
      order by m.created_at
      limit 1;
    end if;
  end if;

  if v_store_id is not null then
    select s.ecosystem_status, s.active, s.active_until
      into v_ecosystem_status, v_store_active, v_active_until
    from public.stores s
    where s.id = v_store_id;
    if not public.is_ntw_master()
      and (
        v_ecosystem_status in ('suspended', 'deleted')
        or (not v_store_active and v_ecosystem_status <> 'pending')
        or (v_active_until is not null and v_active_until <= now())
      ) then
      raise exception 'El acceso a esta tienda está suspendido o vencido. Contacta a la cuenta maestra.';
    end if;
    select m.role::text into v_role
    from public.store_members m
    where m.store_id = v_store_id and m.user_id = v_user_id;
  end if;

  return query
  select
    coalesce(v_account_type, 'person'),
    s.id,
    s.slug,
    v_role,
    public.is_ntw_master(),
    case when public.is_ntw_master() then 'pro'
      when s.plan = 'pro' and s.plan_expires_at > now() then 'pro'
      else 'standard' end,
    s.plan_expires_at
  from (select 1) seed
  left join public.stores s on s.id = v_store_id;
end;
$$;

revoke all on function public.resolve_user_context() from public, anon;
grant execute on function public.resolve_user_context() to authenticated;

create or replace function public.require_ntw_master_store_id()
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid;
begin
  if not public.is_ntw_master() then
    raise exception 'Solo la cuenta maestra puede administrar membresías y pagos Pro';
  end if;
  select id into v_root_store_id
  from public.stores
  where slug = 'nico-the-world';
  if v_root_store_id is null or not public.is_ntw_master_store(v_root_store_id) then
    raise exception 'No se encontró la cuenta maestra de NTW';
  end if;
  return v_root_store_id;
end;
$$;

revoke all on function public.require_ntw_master_store_id() from public, anon, authenticated;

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
  was_pro boolean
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
         child.was_pro
  from public.stores child
  left join lateral (
    select u.email
    from public.store_members member
    join auth.users u on u.id = member.user_id
    where member.store_id = child.id and member.role = 'owner'
    order by member.created_at
    limit 1
  ) owner_user on true
  where child.ecosystem_parent_store_id = v_root_store_id
    and (
      child.plan = 'pro'
      or child.requested_plan = 'pro'
      or child.was_pro
      or child.plan_status in ('pending_payment', 'pending_approval')
    )
  order by child.name, child.id;
end;
$$;

revoke all on function public.get_master_memberships() from public, anon;
grant execute on function public.get_master_memberships() to authenticated;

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
  if p_active is null then
    raise exception 'Indica si la membresía debe activarse o desactivarse';
  end if;

  select * into v_store
  from public.stores
  where id = p_store_id
    and ecosystem_parent_store_id = v_root_store_id
  for update;
  if not found then raise exception 'Cuenta hija no encontrada'; end if;
  if v_store.ecosystem_status = 'deleted' then
    raise exception 'No se puede activar una cuenta eliminada';
  end if;

  v_was_pro := v_store.was_pro or v_store.plan = 'pro';
  if p_active and not (v_was_pro or v_store.requested_plan = 'pro') then
    raise exception 'La cuenta no tiene historial ni solicitud Pro';
  end if;
  if p_active and v_store.plan_status is distinct from 'pending_approval' then
    raise exception 'La solicitud debe estar aprobada y con pago verificado antes de activar Pro';
  end if;
  if p_active and v_store.subscription_payment_provider = 'manual_qr'
    and not exists (
      select 1
      from public.subscription_registration_vouchers voucher
      where voucher.store_id = v_store.id and voucher.status = 'approved'
    ) then
    raise exception 'Aprueba primero el comprobante QR de esta cuenta';
  end if;
  if p_active and v_store.subscription_payment_provider in ('wompi', 'bold', 'mercado_pago')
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
    raise exception 'No hay un pago Wompi conciliado para esta referencia, ciclo y monto';
  end if;
  if p_active and v_store.subscription_payment_provider not in ('manual_qr', 'wompi', 'bold', 'mercado_pago') then
    raise exception 'La solicitud no tiene un comprobante o pago conciliado';
  end if;

  v_old_plan := v_store.plan;
  v_old_status := v_store.plan_status;
  perform set_config('ntw.subscription_rpc', 'true', true);
  perform set_config('ntw.lifecycle_rpc', 'true', true);

  if p_active then
    v_expires_at := case
      when v_store.plan_expires_at > now() then v_store.plan_expires_at
      else now() + case when v_store.billing_cycle = 'monthly'
        then interval '1 month' else interval '1 year' end
    end;
    v_period_end := case
      when v_store.current_period_end > now() then v_store.current_period_end
      else v_expires_at
    end;
    update public.stores
    set plan = 'pro',
        plan_status = 'active',
        plan_expires_at = v_expires_at,
        current_period_end = v_period_end,
        was_pro = true,
        ecosystem_status = 'active',
        active = true,
        subscription_updated_at = now()
    where id = v_store.id
    returning * into v_store;
  else
    update public.stores
    set plan = 'standard',
        plan_status = 'inactive',
        was_pro = v_was_pro,
        ecosystem_status = 'suspended',
        active = false,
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
    v_old_plan,
    v_store.plan,
    v_old_status,
    v_store.plan_status,
    v_store.billing_cycle,
    v_store.payment_provider_ref,
    jsonb_build_object('source', 'master_membership_rpc', 'was_pro', v_store.was_pro),
    auth.uid()
  );

  return query select v_store.id, v_store.name, v_store.plan, v_store.plan_status,
    v_store.plan_expires_at, v_store.current_period_end, v_store.was_pro;
end;
$$;

revoke all on function public.set_master_membership_status(uuid, boolean) from public, anon;
grant execute on function public.set_master_membership_status(uuid, boolean) to authenticated;

create or replace function public.review_subscription_registration_voucher(
  p_voucher_id uuid,
  p_status text
)
returns table (voucher_id uuid, store_id uuid, status text)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_root_store_id uuid := public.require_ntw_master_store_id();
  v_voucher public.subscription_registration_vouchers%rowtype;
  v_store public.stores%rowtype;
  v_old_plan text;
  v_old_status text;
begin
  if p_status is distinct from 'approved' and p_status is distinct from 'rejected' then
    raise exception 'Estado de comprobante no válido';
  end if;

  select * into v_voucher
  from public.subscription_registration_vouchers
  where id = p_voucher_id
  for update;
  if not found then raise exception 'Comprobante no encontrado'; end if;

  select * into v_store
  from public.stores
  where id = v_voucher.store_id
    and ecosystem_parent_store_id = v_root_store_id
  for update;
  if not found then raise exception 'El comprobante no pertenece a una cuenta hija'; end if;
  if v_store.subscription_payment_provider <> 'manual_qr'
    or v_store.plan_status <> 'pending_approval'
    or v_voucher.status <> 'pending_approval' then
    raise exception 'El comprobante ya fue revisado o la solicitud no está pendiente';
  end if;

  v_old_plan := v_store.plan;
  v_old_status := v_store.plan_status;
  perform set_config('ntw.subscription_rpc', 'true', true);
  update public.subscription_registration_vouchers
  set status = p_status, reviewed_by = auth.uid(), reviewed_at = now()
  where id = v_voucher.id
  returning * into v_voucher;

  if p_status = 'rejected' then
    update public.stores
    set plan = 'standard',
        plan_status = 'cancelled',
        was_pro = was_pro or plan = 'pro',
        subscription_updated_at = now()
    where id = v_store.id
    returning * into v_store;
  end if;

  insert into public.store_subscription_events (
    store_id, event_type, previous_plan, new_plan, previous_status, new_status,
    billing_cycle, payment_provider_ref, payload, created_by
  ) values (
    v_store.id,
    case when p_status = 'approved' then 'manual_qr_voucher_approved' else 'manual_qr_voucher_rejected' end,
    v_old_plan,
    v_store.plan,
    v_old_status,
    v_store.plan_status,
    v_store.billing_cycle,
    v_store.payment_provider_ref,
    jsonb_build_object('voucher_id', v_voucher.id, 'status', p_status),
    auth.uid()
  );

  return query select v_voucher.id, v_voucher.store_id, v_voucher.status;
end;
$$;

revoke all on function public.review_subscription_registration_voucher(uuid, text) from public, anon;
grant execute on function public.review_subscription_registration_voucher(uuid, text) to authenticated;

revoke update on public.subscription_registration_vouchers from authenticated;
drop policy if exists subscription_registration_vouchers_master_read on public.subscription_registration_vouchers;
create policy subscription_registration_vouchers_master_read
on public.subscription_registration_vouchers for select to authenticated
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
  v_root_store_id uuid := public.require_ntw_master_store_id();
  v_store public.stores%rowtype;
  v_old_plan text;
  v_old_status text;
  v_expiry timestamptz;
begin
  if p_plan not in ('standard', 'pro') then raise exception 'Plan no válido'; end if;
  if p_plan = 'pro' and p_billing_cycle not in ('monthly', 'annual') then
    raise exception 'Selecciona facturación mensual o anual';
  end if;

  select * into v_store
  from public.stores
  where id = p_store_id and ecosystem_parent_store_id = v_root_store_id
  for update;
  if not found then raise exception 'Negocio hijo no encontrado'; end if;
  if v_store.requested_plan is distinct from p_plan then
    raise exception 'El plan aprobado no coincide con la solicitud';
  end if;
  if p_plan = 'pro' and v_store.plan_status is distinct from 'pending_approval' then
    raise exception 'La solicitud Pro debe estar en pending_approval';
  end if;
  if p_plan = 'pro' and v_store.subscription_payment_provider = 'manual_qr'
    and not exists (
      select 1 from public.subscription_registration_vouchers voucher
      where voucher.store_id = v_store.id and voucher.status = 'approved'
    ) then
    raise exception 'Aprueba primero el comprobante QR de esta cuenta';
  end if;
  if p_plan = 'pro' and v_store.subscription_payment_provider in ('wompi', 'bold', 'mercado_pago')
    and not exists (
      select 1
      from public.subscription_payment_events payment
      where payment.store_id = v_store.id
        and payment.provider = v_store.subscription_payment_provider
        and payment.payment_reference = v_store.payment_provider_ref
        and payment.billing_cycle = p_billing_cycle
        and payment.status = 'reconciled'
        and payment.amount_cop = case
          when p_billing_cycle = 'monthly' then 49000
          when p_billing_cycle = 'annual' then 210000
          else -1
        end
    ) then
    raise exception 'No hay un pago Wompi conciliado para esta referencia, ciclo y monto';
  end if;
  if p_plan = 'pro' and v_store.subscription_payment_provider not in ('manual_qr', 'wompi', 'bold', 'mercado_pago') then
    raise exception 'La solicitud no tiene un comprobante o pago conciliado';
  end if;

  v_old_plan := v_store.plan;
  v_old_status := v_store.plan_status;
  v_expiry := case when p_plan = 'pro'
    then case
      when v_store.plan_expires_at > now() then v_store.plan_expires_at
      else now() + case when p_billing_cycle = 'monthly'
        then interval '1 month' else interval '1 year' end
    end
    else null
  end;
  perform set_config('ntw.subscription_rpc', 'true', true);
  perform set_config('ntw.lifecycle_rpc', 'true', true);

  update public.stores
  set ecosystem_status = 'active',
      active = true,
      approved_at = coalesce(approved_at, now()),
      approved_by = auth.uid(),
      requested_plan = p_plan,
      plan = p_plan,
      billing_cycle = case when p_plan = 'pro' then p_billing_cycle else null end,
      plan_status = 'active',
      plan_expires_at = v_expiry,
      current_period_end = case when p_plan = 'pro'
        then greatest(coalesce(v_store.current_period_end, v_expiry), v_expiry)
        else null
      end,
      was_pro = v_store.was_pro or p_plan = 'pro',
      subscription_updated_at = now()
  where id = v_store.id
  returning * into v_store;

  insert into public.store_subscription_events (
    store_id, event_type, previous_plan, new_plan, previous_status, new_status,
    billing_cycle, payment_provider_ref, payload, created_by
  ) values (
    v_store.id, 'business_registration_approved', v_old_plan, p_plan,
    v_old_status, 'active', case when p_plan = 'pro' then p_billing_cycle else null end,
    v_store.payment_provider_ref,
    jsonb_build_object('approved_by', auth.uid(), 'source', 'manual_master_approval'),
    auth.uid()
  );

  return query select v_store.id, v_store.plan, v_store.plan_status, v_store.ecosystem_status;
end;
$$;

revoke all on function public.approve_business_registration(uuid, text, text) from public, anon;
grant execute on function public.approve_business_registration(uuid, text, text) to authenticated;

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
  v_expected_amount numeric;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'Solo el webhook autorizado puede registrar conciliaciones';
  end if;
  if p_provider not in ('wompi', 'bold', 'mercado_pago') then raise exception 'Proveedor de pago no válido'; end if;
  if p_billing_cycle not in ('monthly', 'annual') then raise exception 'Ciclo de facturación no válido'; end if;
  if nullif(trim(coalesce(p_event_id, '')), '') is null then raise exception 'event_id es obligatorio'; end if;
  v_expected_amount := case when p_billing_cycle = 'annual' then 210000 else 49000 end;
  if p_amount_cop is distinct from v_expected_amount then raise exception 'El monto no coincide con el ciclo de facturación'; end if;

  select * into v_store from public.stores where id = p_store_id for update;
  if not found then raise exception 'Solicitud de tienda no encontrada'; end if;
  if v_store.requested_plan is distinct from 'pro'
    or v_store.plan_status is distinct from 'pending_payment'
    or v_store.billing_cycle is distinct from p_billing_cycle
    or v_store.subscription_payment_provider is distinct from p_provider
    or v_store.payment_provider_ref is distinct from p_payment_reference
    or nullif(trim(coalesce(p_payment_reference, '')), '') is null then
    raise exception 'La solicitud de pago ya no coincide con el evento';
  end if;

  insert into public.subscription_payment_events (
    event_id, store_id, provider, billing_cycle, payment_reference,
    amount_cop, status, raw_payload_hash, reconciled_at
  ) values (
    p_event_id, p_store_id, p_provider, p_billing_cycle,
    left(trim(coalesce(p_payment_reference, '')), 255),
    greatest(coalesce(p_amount_cop, 0), 0), 'reconciled',
    left(trim(coalesce(p_raw_payload_hash, '')), 128), now()
  )
  on conflict on constraint subscription_payment_events_event_id_key do nothing
  returning id into v_event_id;

  if v_event_id is null then
    if not exists (
      select 1 from public.subscription_payment_events payment
      where payment.event_id = p_event_id
        and payment.store_id = p_store_id
        and payment.provider = p_provider
        and payment.billing_cycle = p_billing_cycle
        and payment.payment_reference = p_payment_reference
        and payment.amount_cop = p_amount_cop
        and payment.status = 'reconciled'
    ) then
      raise exception 'El event_id ya pertenece a un evento diferente';
    end if;
    return query select p_event_id, 'reconciled', true;
    return;
  end if;

  perform set_config('ntw.subscription_rpc', 'true', true);
  update public.stores
  set plan_status = 'pending_approval',
      subscription_payment_provider = p_provider,
      payment_provider_ref = left(trim(coalesce(p_payment_reference, '')), 255),
      subscription_updated_at = now()
  where id = p_store_id;

  insert into public.store_subscription_events (
    store_id, event_type, previous_plan, new_plan, previous_status, new_status,
    billing_cycle, payment_provider_ref, payload, created_by
  ) values (
    p_store_id, 'payment_reconciled_pending_admin_approval', 'pro', 'pro',
    'pending_payment', 'pending_approval', p_billing_cycle,
    left(trim(coalesce(p_payment_reference, '')), 255),
    jsonb_build_object('event_id', p_event_id, 'provider', p_provider, 'amount_cop', p_amount_cop),
    null
  );

  return query select p_event_id, 'pending_approval', false;
end;
$$;

create or replace function public.register_subscription_payment_failure(
  p_store_id uuid,
  p_provider text,
  p_billing_cycle text,
  p_amount_cop numeric,
  p_event_id text,
  p_payment_reference text,
  p_payment_status text,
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
  v_expected_amount numeric;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'Solo el webhook autorizado puede registrar rechazos';
  end if;
  if p_provider not in ('wompi', 'bold', 'mercado_pago') then raise exception 'Proveedor de pago no válido'; end if;
  if p_billing_cycle not in ('monthly', 'annual') then raise exception 'Ciclo de facturación no válido'; end if;
  if p_payment_status is distinct from 'failed' and p_payment_status is distinct from 'expired' then
    raise exception 'Estado de pago no válido';
  end if;
  if nullif(trim(coalesce(p_event_id, '')), '') is null then raise exception 'event_id es obligatorio'; end if;
  if nullif(trim(coalesce(p_payment_reference, '')), '') is null then raise exception 'Referencia de pago obligatoria'; end if;
  v_expected_amount := case when p_billing_cycle = 'annual' then 210000 else 49000 end;
  if p_amount_cop is distinct from v_expected_amount then raise exception 'El monto no coincide con el ciclo de facturación'; end if;

  select * into v_store from public.stores where id = p_store_id for update;
  if not found then raise exception 'Solicitud de tienda no encontrada'; end if;
  if v_store.requested_plan is distinct from 'pro'
    or v_store.plan_status is distinct from 'pending_payment'
    or v_store.billing_cycle is distinct from p_billing_cycle
    or v_store.subscription_payment_provider is distinct from p_provider
    or v_store.payment_provider_ref is distinct from p_payment_reference then
    raise exception 'La solicitud ya no coincide con el rechazo recibido';
  end if;

  insert into public.subscription_payment_events (
    event_id, store_id, provider, billing_cycle, payment_reference,
    amount_cop, status, raw_payload_hash, reconciled_at
  ) values (
    p_event_id, p_store_id, p_provider, p_billing_cycle,
    left(trim(p_payment_reference), 255), p_amount_cop, p_payment_status,
    left(trim(coalesce(p_raw_payload_hash, '')), 128), null
  )
  on conflict on constraint subscription_payment_events_event_id_key do nothing
  returning id into v_event_id;

  if v_event_id is null then
    if not exists (
      select 1 from public.subscription_payment_events payment
      where payment.event_id = p_event_id
        and payment.store_id = p_store_id
        and payment.provider = p_provider
        and payment.billing_cycle = p_billing_cycle
        and payment.payment_reference = p_payment_reference
        and payment.amount_cop = p_amount_cop
        and payment.status = p_payment_status
    ) then
      raise exception 'El event_id ya pertenece a un evento diferente';
    end if;
    return query select p_event_id, p_payment_status, true;
    return;
  end if;

  perform set_config('ntw.subscription_rpc', 'true', true);
  update public.stores
  set plan_status = 'cancelled',
      subscription_updated_at = now()
  where id = p_store_id;

  insert into public.store_subscription_events (
    store_id, event_type, previous_plan, new_plan, previous_status, new_status,
    billing_cycle, payment_provider_ref, payload, created_by
  ) values (
    p_store_id, 'payment_' || p_payment_status, 'pro', 'pro',
    'pending_payment', 'cancelled', p_billing_cycle, p_payment_reference,
    jsonb_build_object('event_id', p_event_id, 'provider', p_provider, 'amount_cop', p_amount_cop),
    null
  );
  return query select p_event_id, p_payment_status, false;
end;
$$;

revoke all on function public.register_subscription_payment_event(uuid, text, text, numeric, text, text, text)
  from public, anon, authenticated;
grant execute on function public.register_subscription_payment_event(uuid, text, text, numeric, text, text, text)
  to service_role;
revoke all on function public.register_subscription_payment_failure(uuid, text, text, numeric, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.register_subscription_payment_failure(uuid, text, text, numeric, text, text, text, text)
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
  v_root_store_id uuid;
  v_store public.stores%rowtype;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if not public.is_store_admin(p_store_id) then raise exception 'Solo el propietario puede registrar el comprobante'; end if;
  select id into v_root_store_id from public.stores where slug = 'nico-the-world';
  select * into v_store from public.stores
  where id = p_store_id and ecosystem_parent_store_id = v_root_store_id
  for update;
  if not found then raise exception 'Tienda hija no encontrada'; end if;
  if v_store.requested_plan is distinct from 'pro' then raise exception 'La tienda no tiene solicitud Pro'; end if;

  perform set_config('ntw.subscription_rpc', 'true', true);
  update public.stores
  set plan_status = 'pending_approval',
      subscription_payment_provider = 'manual_qr',
      payment_provider_ref = left(trim(coalesce(p_payment_reference, '')), 255),
      subscription_updated_at = now()
  where id = p_store_id
  returning * into v_store;

  insert into public.store_subscription_events (
    store_id, event_type, previous_plan, new_plan, previous_status, new_status,
    billing_cycle, payment_provider_ref, payload, created_by
  ) values (
    p_store_id, 'manual_qr_submission', 'pro', 'pro',
    'pending_payment', 'pending_approval', v_store.billing_cycle,
    v_store.payment_provider_ref,
    jsonb_build_object('provider', 'manual_qr', 'payment_reference', v_store.payment_provider_ref),
    auth.uid()
  );

  return query select v_store.id, v_store.plan_status,
    v_store.subscription_payment_provider, v_store.payment_provider_ref;
end;
$$;

revoke all on function public.register_manual_qr_subscription_request(uuid, text) from public, anon;
grant execute on function public.register_manual_qr_subscription_request(uuid, text) to authenticated;

drop function if exists public.get_ecosystem_registration_queue();
create function public.get_ecosystem_registration_queue()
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
  v_root_store_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if not public.is_ntw_master() then return; end if;
  v_root_store_id := public.require_ntw_master_store_id();
  return query
  select child.id, child.slug, child.name, source_store.id, source_store.slug,
    child.ecosystem_status,
    child.requested_plan, child.plan_status, child.billing_cycle,
    child.subscription_payment_provider, child.payment_provider_ref,
    child.plan, child.plan_expires_at, child.approved_at,
    (select count(*) from public.store_members member where member.store_id = child.id),
    (select account.email::text
      from public.store_members member
      join auth.users account on account.id = member.user_id
      where member.store_id = child.id and member.role = 'owner'
      order by member.created_at limit 1),
    child.was_pro
  from public.stores child
  left join public.stores source_store on source_store.id = child.registration_source_store_id
  where child.ecosystem_parent_store_id = v_root_store_id
  order by child.created_at desc;
end;
$$;

revoke all on function public.get_ecosystem_registration_queue() from public, anon;
grant execute on function public.get_ecosystem_registration_queue() to authenticated;

drop function if exists public.get_ecosystem_stores();
create function public.get_ecosystem_stores()
returns table (
  store_id uuid,
  store_slug text,
  store_name text,
  ecosystem_status text,
  plan text,
  plan_status text,
  requested_plan text,
  was_pro boolean,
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
    select id into v_owner_store_id from public.stores where slug = 'nico-the-world';
  else
    select pref.active_store_id into v_owner_store_id
    from public.account_preferences pref where pref.user_id = auth.uid();
    if v_owner_store_id is null or not public.is_store_admin(v_owner_store_id) then
      raise exception 'Selecciona una tienda administrada por esta cuenta';
    end if;
  end if;
  return query
  select child.id, child.slug, child.name, child.ecosystem_status,
    child.plan, child.plan_status, child.requested_plan, child.was_pro,
    child.plan_expires_at, child.approved_at,
    (select count(*) from public.store_members member where member.store_id = child.id)
  from public.stores child
  where child.ecosystem_parent_store_id = v_owner_store_id
  order by child.created_at desc;
end;
$$;

revoke all on function public.get_ecosystem_stores() from public, anon;
grant execute on function public.get_ecosystem_stores() to authenticated;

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
  v_old_status text;
  v_slug text;
  v_parent_id uuid;
  v_store public.stores%rowtype;
  v_is_membership boolean;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_status not in ('active', 'suspended', 'deleted') then
    raise exception 'Estado de ecosistema no válido';
  end if;
  select id into v_root_store_id from public.stores where slug = 'nico-the-world';
  select * into v_store from public.stores where id = p_store_id for update;
  if not found then raise exception 'Tienda no encontrada'; end if;
  if v_store.slug = 'nico-the-world' and p_status <> 'active' then
    raise exception 'La tienda raíz no se puede suspender ni eliminar desde este flujo';
  end if;

  if not (
    (public.is_ntw_master() and v_store.ecosystem_parent_store_id = v_root_store_id)
    or v_store.ecosystem_parent_store_id in (
      select member.store_id from public.store_members member
      where member.user_id = auth.uid() and member.role = 'owner'
    )
  ) then
    raise exception 'Solo el dueño del ecosistema correspondiente puede cambiar este estado';
  end if;

  v_is_membership := v_store.plan = 'pro'
    or v_store.requested_plan = 'pro'
    or v_store.was_pro
    or v_store.plan_status in ('pending_payment', 'pending_approval');
  if v_is_membership then
    raise exception 'Las membresías Pro se administran únicamente desde Clientes / CRM → Membresías';
  end if;

  v_old_status := v_store.ecosystem_status;
  v_slug := v_store.slug;
  v_parent_id := v_store.ecosystem_parent_store_id;
  perform set_config('ntw.lifecycle_rpc', 'true', true);
  update public.stores
  set ecosystem_status = p_status,
      approved_at = case when p_status = 'active' then coalesce(approved_at, now()) else approved_at end,
      approved_by = case when p_status = 'active' then auth.uid() else approved_by end,
      suspended_at = case when p_status = 'suspended' then now() else null end,
      deleted_at = case when p_status = 'deleted' then now() else null end,
      deleted_by = case when p_status = 'deleted' then auth.uid() else null end,
      active = (p_status = 'active')
  where id = p_store_id;

  insert into public.ecosystem_lifecycle (
    store_id, previous_status, new_status, reason, actor_user_id
  ) values (
    p_store_id, v_old_status, p_status, left(coalesce(p_reason, ''), 1000), auth.uid()
  );
  if v_parent_id is not null then
    insert into public.ecosystem_notifications (
      recipient_store_id, subject_store_id, notification_type, payload
    ) values (
      v_parent_id, p_store_id, 'business_status_changed',
      jsonb_build_object('store_slug', v_slug, 'status', p_status)
    );
  end if;
end;
$$;

revoke all on function public.set_store_ecosystem_status(uuid, text, text) from public, anon;
grant execute on function public.set_store_ecosystem_status(uuid, text, text) to authenticated;

create or replace function public.apply_business_signup_metadata()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_store_slug text;
  v_requested_plan text;
  v_payment_method text;
  v_billing_cycle text;
begin
  if lower(coalesce(new.email, '')) = 'ncodeworldoficial@gmail.com'
    or lower(coalesce(new.raw_user_meta_data ->> 'account_type', 'business')) <> 'business' then
    return new;
  end if;

  v_store_slug := 'store-' || left(replace(new.id::text, '-', ''), 8);
  v_requested_plan := case when new.raw_user_meta_data ->> 'requested_plan' = 'pro' then 'pro' else 'standard' end;
  v_payment_method := case when new.raw_user_meta_data ->> 'payment_method' = 'manual_qr' then 'manual_qr' else 'virtual' end;
  v_billing_cycle := case when new.raw_user_meta_data ->> 'billing_cycle' = 'annual' then 'annual' else 'monthly' end;

  select id into v_store_id from public.stores where slug = v_store_slug;
  if v_store_id is null then raise exception 'No se encontró la tienda creada para el nuevo negocio'; end if;

  perform set_config('ntw.subscription_rpc', 'true', true);
  update public.stores
  set name = coalesce(nullif(trim(new.raw_user_meta_data ->> 'store_name'), ''), name),
      whatsapp = left(regexp_replace(coalesce(new.raw_user_meta_data ->> 'whatsapp', ''), '\D', '', 'g'), 24),
      tax_id_type = nullif(trim(new.raw_user_meta_data ->> 'tax_id_type'), ''),
      tax_id = coalesce(nullif(trim(new.raw_user_meta_data ->> 'tax_id'), ''), ''),
      main_address = nullif(trim(new.raw_user_meta_data ->> 'main_address'), ''),
      requested_plan = v_requested_plan,
      plan_status = case
        when v_requested_plan <> 'pro' then 'standard'
        when v_payment_method = 'manual_qr' then 'pending_approval'
        else 'pending_payment'
      end,
      billing_cycle = case when v_requested_plan = 'pro' then v_billing_cycle else null end,
      subscription_payment_provider = case
        when v_requested_plan = 'pro' and v_payment_method = 'manual_qr' then 'manual_qr'
        else 'manual'
      end,
      payment_provider_ref = case when v_requested_plan = 'pro'
        then left(trim(coalesce(new.raw_user_meta_data ->> 'payment_reference', '')), 255)
        else ''
      end,
      subscription_updated_at = now(),
      onboarding_complete = true
  where id = v_store_id;
  return new;
end;
$$;

drop trigger if exists zz_ntw_apply_business_signup_metadata on auth.users;
create trigger zz_ntw_apply_business_signup_metadata
after insert on auth.users
for each row execute function public.apply_business_signup_metadata();

revoke all on function public.apply_business_signup_metadata() from public, anon, authenticated;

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
    and not public.is_ntw_master() then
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

revoke all on function public.expire_pending_subscription_payments(integer) from public, anon, authenticated;
grant execute on function public.expire_pending_subscription_payments(integer) to service_role;
grant execute on function public.expire_pending_subscription_payments(integer) to authenticated;

notify pgrst, 'reload schema';
