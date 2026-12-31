create extension if not exists pg_cron;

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
  select id into v_root_store_id
  from public.stores
  where slug = 'nico-the-world';

  if v_root_store_id is null or not public.is_ntw_master_store(v_root_store_id) then
    raise exception 'Solo la cuenta maestra puede consultar membresías';
  end if;

  return query
  select child.id,
         child.name,
         owner_user.email,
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
    where member.store_id = child.id
      and member.role = 'owner'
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
  v_root_store_id uuid;
  v_store public.stores%rowtype;
  v_was_pro boolean;
  v_expires_at timestamptz;
  v_period_end timestamptz;
  v_old_plan text;
  v_old_status text;
  v_next_plan text;
  v_next_status text;
begin
  select id into v_root_store_id
  from public.stores
  where slug = 'nico-the-world';

  if v_root_store_id is null or not public.is_ntw_master_store(v_root_store_id) then
    raise exception 'Solo la cuenta maestra puede cambiar membresías';
  end if;
  if p_active is null then raise exception 'Indica si la membresía debe activarse o desactivarse'; end if;

  select * into v_store
  from public.stores
  where id = p_store_id
    and ecosystem_parent_store_id = v_root_store_id
  for update;
  if v_store.id is null then raise exception 'Cuenta hija no encontrada'; end if;

  v_was_pro := v_store.was_pro or v_store.plan = 'pro';
  if p_active and not (v_was_pro or v_store.requested_plan = 'pro') then
    raise exception 'La cuenta no tiene historial ni solicitud Pro';
  end if;
  if p_active
    and v_store.payment_provider = 'manual_qr'
    and not exists (
      select 1
      from public.subscription_registration_vouchers voucher
      where voucher.store_id = v_store.id
        and voucher.status = 'approved'
    ) then
    raise exception 'Aprueba primero el comprobante QR de esta cuenta';
  end if;
  v_old_plan := v_store.plan;
  v_old_status := v_store.plan_status;

  if p_active then
    v_next_plan := 'pro';
    v_next_status := 'active';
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
    set plan = v_next_plan,
        plan_status = v_next_status,
        plan_expires_at = v_expires_at,
        current_period_end = v_period_end,
        was_pro = true,
        ecosystem_status = 'active',
        active = true,
        subscription_updated_at = now()
    where id = v_store.id
    returning * into v_store;
  else
    v_next_plan := 'standard';
    v_next_status := 'inactive';
    perform set_config('ntw.subscription_expiration_rpc', 'true', true);
    update public.stores
    set plan = v_next_plan,
        plan_status = v_next_status,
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
  v_root_store_id uuid;
  v_voucher public.subscription_registration_vouchers%rowtype;
  v_store public.stores%rowtype;
  v_old_plan text;
  v_old_status text;
begin
  select id into v_root_store_id
  from public.stores
  where slug = 'nico-the-world';

  if v_root_store_id is null or not public.is_ntw_master_store(v_root_store_id) then
    raise exception 'Solo la cuenta maestra puede revisar comprobantes';
  end if;
  if p_status not in ('approved', 'rejected') then
    raise exception 'Estado de comprobante no válido';
  end if;

  select * into v_voucher
  from public.subscription_registration_vouchers
  where id = p_voucher_id
  for update;
  if v_voucher.id is null then raise exception 'Comprobante no encontrado'; end if;

  select * into v_store
  from public.stores
  where id = v_voucher.store_id
    and ecosystem_parent_store_id = v_root_store_id
  for update;
  if v_store.id is null then raise exception 'El comprobante no pertenece a una cuenta hija'; end if;
  if v_store.payment_provider <> 'manual_qr'
    or v_store.plan_status <> 'pending_approval'
    or v_voucher.status <> 'pending_approval' then
    raise exception 'El comprobante ya fue revisado o la solicitud no está pendiente';
  end if;
  v_old_plan := v_store.plan;
  v_old_status := v_store.plan_status;

  update public.subscription_registration_vouchers
  set status = p_status,
      reviewed_by = auth.uid(),
      reviewed_at = now()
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
drop policy if exists subscription_registration_vouchers_master_update on public.subscription_registration_vouchers;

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
  v_root_store_id uuid;
  v_store public.stores%rowtype;
  v_old_plan text;
  v_old_status text;
  v_expiry timestamptz;
begin
  select id into v_root_store_id from public.stores where slug = 'nico-the-world';
  if v_root_store_id is null or not public.is_ntw_master_store(v_root_store_id) then
    raise exception 'Solo la cuenta maestra puede aprobar registros';
  end if;
  if p_plan not in ('standard', 'pro') then raise exception 'Plan no válido'; end if;
  if p_plan = 'pro' and p_billing_cycle not in ('monthly', 'annual') then
    raise exception 'Selecciona facturación mensual o anual';
  end if;

  select * into v_store
  from public.stores
  where id = p_store_id
    and ecosystem_parent_store_id = v_root_store_id
  for update;
  if v_store.id is null then raise exception 'Negocio hijo no encontrado'; end if;
  if v_store.requested_plan is distinct from p_plan then
    raise exception 'El plan aprobado no coincide con la solicitud';
  end if;
  if p_plan = 'pro' and v_store.plan_status is distinct from 'pending_approval' then
    raise exception 'La solicitud Pro debe estar en pending_approval';
  end if;
  if p_plan = 'pro' and v_store.payment_provider = 'manual_qr'
    and not exists (
      select 1
      from public.subscription_registration_vouchers voucher
      where voucher.store_id = v_store.id
        and voucher.status = 'approved'
    ) then
    raise exception 'Aprueba primero el comprobante QR de esta cuenta';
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
  v_requested_plan := case
    when new.raw_user_meta_data ->> 'requested_plan' = 'pro' then 'pro'
    else 'standard'
  end;
  v_payment_method := case
    when new.raw_user_meta_data ->> 'payment_method' = 'manual_qr' then 'manual_qr'
    else 'virtual'
  end;
  v_billing_cycle := case
    when new.raw_user_meta_data ->> 'billing_cycle' = 'annual' then 'annual'
    else 'monthly'
  end;

  select id into v_store_id
  from public.stores
  where slug = v_store_slug;
  if v_store_id is null then
    raise exception 'No se encontró la tienda creada para el nuevo negocio';
  end if;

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
      payment_provider = case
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

create or replace function public.run_subscription_expirations()
returns table (expired_memberships bigint, expired_pending_payments bigint)
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
    and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'Solo el programador de tareas o service_role puede ejecutar vencimientos';
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('ntw.subscription_expiration_rpc', 'true', true);
  return query select public.expire_pro_memberships(),
    public.expire_pending_subscription_payments(48);
end;
$$;

create or replace function public.enforce_store_plan_update()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if new.plan is distinct from old.plan
    or new.plan_expires_at is distinct from old.plan_expires_at then
    if not public.is_ntw_master()
      and current_setting('ntw.subscription_expiration_rpc', true) is distinct from 'true' then
      raise exception 'Solo la cuenta maestra NTW POS puede cambiar el plan';
    end if;
    if new.plan = 'pro' and (new.plan_expires_at is null or new.plan_expires_at <= now()) then
      raise exception 'El plan Pro requiere una fecha de vencimiento futura';
    end if;
    if new.plan = 'standard' then
      if current_setting('ntw.subscription_expiration_rpc', true) is distinct from 'true' then
        new.plan_expires_at := null;
      end if;
    end if;
  end if;

  if (
    new.brand_heading_font is distinct from old.brand_heading_font
    or new.brand_texture_url is distinct from old.brand_texture_url
  ) and not public.store_has_feature(new.id, 'advanced_branding') then
    raise exception 'La personalización avanzada requiere el plan Pro';
  end if;
  if (
    new.payment_provider is distinct from old.payment_provider
    or new.public_payment_link is distinct from old.public_payment_link
  ) and (
    new.payment_provider in ('bold', 'stripe')
    or new.public_payment_link is not null
  ) and not public.store_has_feature(new.id, 'bold_payments') then
    raise exception 'Los enlaces de pago externos requieren el plan Pro';
  end if;
  return new;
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
    and subscription_updated_at < now() - make_interval(hours = greatest(p_older_than_hours, 1));
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.expire_pending_subscription_payments(integer) from public, anon, authenticated;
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

  perform set_config('ntw.subscription_expiration_rpc', 'true', true);
  update public.stores
  set plan = 'standard',
      plan_status = 'inactive',
      was_pro = true,
      subscription_updated_at = now()
  where plan = 'pro'
    and plan_expires_at is not null
    and plan_expires_at < now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.expire_pro_memberships() from public, anon, authenticated;
grant execute on function public.expire_pro_memberships() to service_role;
grant execute on function public.expire_pro_memberships() to authenticated;

revoke all on function public.run_subscription_expirations() from public, anon, authenticated;
grant execute on function public.run_subscription_expirations() to service_role;

comment on function public.expire_pro_memberships() is
  'Baja membresías Pro vencidas a Estándar y conserva was_pro=true; se ejecuta cada 30 minutos por ntw-subscription-expiration.';
comment on function public.expire_pending_subscription_payments(integer) is
  'Cancela solicitudes de pago pendientes con antigüedad configurable y conserva el historial previo en was_pro.';
comment on function public.run_subscription_expirations() is
  'Wrapper exclusivo para pg_cron/service_role: expira membresías Pro y solicitudes de pago pendientes en la misma transacción.';

select cron.schedule(
  'ntw-subscription-expiration',
  '*/30 * * * *',
  'select public.run_subscription_expirations();'
);

notify pgrst, 'reload schema';
