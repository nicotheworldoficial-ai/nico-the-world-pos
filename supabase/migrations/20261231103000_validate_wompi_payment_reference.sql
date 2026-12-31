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
  v_existing public.subscription_payment_events%rowtype;
  v_event_id uuid;
  v_payment_reference text := left(trim(coalesce(p_payment_reference,'')),255);
  v_reference_prefix text;
  v_expected_amount numeric;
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

  if p_provider='wompi' then
    v_expected_amount := case p_billing_cycle when 'monthly' then 49000 else 210000 end;
    v_reference_prefix := 'NTW-' || v_store.slug || '-' || p_billing_cycle || '-';
    if v_store.payment_provider is distinct from 'wompi'
        or v_store.payment_provider_ref is distinct from v_payment_reference
        or v_store.billing_cycle is distinct from p_billing_cycle
        or p_amount_cop is distinct from v_expected_amount
        or left(v_payment_reference,length(v_reference_prefix)) <> v_reference_prefix
        or substring(v_payment_reference from length(v_reference_prefix)+1)
          !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'La referencia, el ciclo o el monto Wompi no coincide con la solicitud';
    end if;
  end if;

  select * into v_existing
  from public.subscription_payment_events
  where subscription_payment_events.event_id=p_event_id
  for update;
  if found then
    if v_existing.store_id is distinct from p_store_id
        or v_existing.provider is distinct from p_provider
        or v_existing.billing_cycle is distinct from p_billing_cycle
        or v_existing.payment_reference is distinct from v_payment_reference
        or v_existing.amount_cop is distinct from greatest(coalesce(p_amount_cop,0),0) then
      raise exception 'event_id ya está asociado a un pago diferente';
    end if;
    return query select p_event_id,'reconciled',true;
    return;
  end if;

  if p_provider='wompi' and v_store.plan_status is distinct from 'pending_payment' then
    raise exception 'La solicitud Wompi ya no está pendiente de pago';
  end if;
  if p_provider<>'wompi' and v_store.plan_status not in ('pending_payment','pending_approval') then
    return query select p_event_id,'ignored',true;
    return;
  end if;

  insert into public.subscription_payment_events (
    event_id,store_id,provider,billing_cycle,payment_reference,
    amount_cop,status,raw_payload_hash,reconciled_at
  ) values (
    p_event_id,p_store_id,p_provider,p_billing_cycle,v_payment_reference,
    greatest(coalesce(p_amount_cop,0),0),'reconciled',
    left(trim(coalesce(p_raw_payload_hash,'')),128),now()
  )
  on conflict (event_id) do nothing
  returning id into v_event_id;

  if v_event_id is null then
    select * into v_existing
    from public.subscription_payment_events
    where subscription_payment_events.event_id=p_event_id;
    if not found
        or v_existing.store_id is distinct from p_store_id
        or v_existing.provider is distinct from p_provider
        or v_existing.billing_cycle is distinct from p_billing_cycle
        or v_existing.payment_reference is distinct from v_payment_reference
        or v_existing.amount_cop is distinct from greatest(coalesce(p_amount_cop,0),0) then
      raise exception 'event_id ya está asociado a un pago diferente';
    end if;
    return query select p_event_id,'reconciled',true;
    return;
  end if;

  update public.stores
  set plan_status='pending_approval',
      payment_provider=p_provider,
      payment_provider_ref=v_payment_reference,
      billing_cycle=p_billing_cycle,
      subscription_updated_at=now()
  where id=p_store_id;

  insert into public.store_subscription_events (
    store_id,event_type,previous_plan,new_plan,previous_status,new_status,billing_cycle,
    payment_provider_ref,payload,created_by
  ) values (
    p_store_id,'payment_reconciled_pending_admin_approval','pro','pro',
    'pending_payment','pending_approval',p_billing_cycle,
    v_payment_reference,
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

notify pgrst, 'reload schema';
