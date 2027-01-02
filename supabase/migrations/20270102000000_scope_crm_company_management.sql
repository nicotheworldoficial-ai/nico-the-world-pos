begin;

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
  v_root_store_id := public.require_ntw_master_store_id();
  if public.is_ntw_master() then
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
  select child.id,
         child.slug,
         child.name,
         source_store.id,
         source_store.slug,
         child.ecosystem_status,
         child.requested_plan,
         child.plan_status,
         child.billing_cycle,
         child.subscription_payment_provider,
         child.payment_provider_ref,
         child.plan,
         child.plan_expires_at,
         child.approved_at,
         (select count(*) from public.store_members member where member.store_id = child.id),
         (select account.email::text
          from public.store_members member
          join auth.users account on account.id = member.user_id
          where member.store_id = child.id and member.role = 'owner'
          order by member.created_at
          limit 1),
         child.was_pro
  from public.stores child
  left join public.stores source_store on source_store.id = child.registration_source_store_id
  where child.ecosystem_parent_store_id = v_root_store_id
    and child.registration_source_store_id = v_root_store_id
  order by child.created_at desc;
end;
$$;

revoke all on function public.get_ecosystem_registration_queue() from public, anon;
grant execute on function public.get_ecosystem_registration_queue() to authenticated;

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
  voucher_status text,
  ecosystem_status text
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
      and (event.payment_reference = child.payment_provider_ref or child.payment_provider_ref is null)
    order by event.received_at desc
    limit 1
  ) payment_event on true
  left join lateral (
    select registration_voucher.status
    from public.subscription_registration_vouchers registration_voucher
    where registration_voucher.store_id = child.id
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
  active_member_count bigint,
  registration_source_store_id uuid,
  registration_source_store_slug text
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
    v_owner_store_id := public.require_ntw_master_store_id();
  else
    select pref.active_store_id into v_owner_store_id
    from public.account_preferences pref
    where pref.user_id = auth.uid();
    if v_owner_store_id is null or not public.is_store_admin(v_owner_store_id) then
      raise exception 'Selecciona una tienda administrada por esta cuenta';
    end if;
  end if;

  return query
  select child.id,
         child.slug,
         child.name,
         child.ecosystem_status,
         child.plan,
         child.plan_status,
         child.requested_plan,
         child.was_pro,
         child.plan_expires_at,
         child.approved_at,
         (select count(*) from public.store_members member where member.store_id = child.id),
         child.registration_source_store_id,
         source.slug
  from public.stores child
  left join public.stores source on source.id = child.registration_source_store_id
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
  v_manager_store_id uuid;
  v_old_status text;
  v_slug text;
  v_store public.stores%rowtype;
  v_has_membership boolean;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_status is null or p_status not in ('active', 'suspended', 'deleted') then
    raise exception 'Estado de ecosistema no válido';
  end if;

  v_root_store_id := public.require_ntw_master_store_id();
  if public.is_ntw_master() then
    v_manager_store_id := v_root_store_id;
  else
    select pref.active_store_id into v_manager_store_id
    from public.account_preferences pref
    where pref.user_id = auth.uid();
    if v_manager_store_id is null or not public.is_store_admin(v_manager_store_id) then
      raise exception 'Selecciona una tienda administrada por esta cuenta';
    end if;
  end if;

  select * into v_store
  from public.stores child
  where child.id = p_store_id
    and child.registration_source_store_id = v_manager_store_id
    and child.ecosystem_parent_store_id = v_root_store_id
  for update;
  if not found then
    raise exception 'La empresa no está registrada desde el enlace de esta tienda';
  end if;
  if v_store.slug = 'nico-the-world' then
    raise exception 'La tienda raíz no se puede cambiar desde este flujo';
  end if;

  v_has_membership := coalesce(v_store.plan = 'pro', false)
    or coalesce(v_store.requested_plan = 'pro', false)
    or coalesce(v_store.was_pro, false)
    or coalesce(v_store.plan_status in ('pending_payment', 'pending_approval'), false);
  if v_has_membership and not (
    public.is_ntw_master()
    and (
      p_status = 'deleted'
      or (p_status = 'active' and v_store.ecosystem_status = 'deleted')
    )
  ) then
    raise exception 'Solo la cuenta padre puede eliminar una cuenta con membresía; los beneficios Pro se administran en Clientes / CRM → Membresías';
  end if;

  v_old_status := v_store.ecosystem_status;
  v_slug := v_store.slug;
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
    v_store.id, v_old_status, p_status, left(coalesce(p_reason, ''), 1000), auth.uid()
  );

  insert into public.ecosystem_notifications (
    recipient_store_id, subject_store_id, notification_type, payload
  ) values (
    v_manager_store_id, v_store.id, 'business_status_changed',
    jsonb_build_object('store_slug', v_slug, 'status', p_status)
  );
end;
$$;

revoke all on function public.set_store_ecosystem_status(uuid, text, text) from public, anon;
grant execute on function public.set_store_ecosystem_status(uuid, text, text) to authenticated;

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
  where id = p_store_id and ecosystem_parent_store_id = v_root_store_id
  for update;
  if not found then raise exception 'Cuenta de membresía no encontrada'; end if;
  if v_store.ecosystem_status = 'deleted' then
    raise exception 'No se puede activar una cuenta eliminada';
  end if;

  v_was_pro := v_store.was_pro or v_store.plan = 'pro';
  if p_active and not (v_was_pro or v_store.requested_plan = 'pro') then
    raise exception 'La cuenta no tiene historial ni solicitud Pro';
  end if;
  if p_active and coalesce(v_store.plan_status, '') not in ('pending_approval', 'inactive') then
    raise exception 'La solicitud debe estar aprobada y con pago verificado antes de activar Pro';
  end if;
  if p_active and v_store.plan_status = 'inactive'
    and (not v_store.was_pro or v_store.plan_expires_at is null or v_store.plan_expires_at <= now()) then
    raise exception 'La membresía anterior venció; se requiere una nueva solicitud de pago';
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
    raise exception 'No hay un pago conciliado para esta referencia, ciclo y monto';
  end if;
  if p_active and coalesce(v_store.subscription_payment_provider, '') not in ('manual_qr', 'wompi', 'bold', 'mercado_pago') then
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

revoke all on function public.approve_business_registration(uuid, text, text)
  from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
