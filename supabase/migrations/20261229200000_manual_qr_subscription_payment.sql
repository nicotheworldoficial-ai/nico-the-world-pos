alter table public.stores drop constraint if exists stores_payment_provider_check;
alter table public.stores add constraint stores_payment_provider_check
  check (payment_provider in ('manual','stripe','bold','wompi','mercado_pago','manual_qr'));

do $$
begin
  if to_regclass('public.subscription_payment_events') is not null then
    alter table public.subscription_payment_events drop constraint if exists subscription_payment_events_provider_check;
    alter table public.subscription_payment_events add constraint subscription_payment_events_provider_check
      check (provider in ('wompi','bold','mercado_pago','manual_qr'));
  end if;
end
$$;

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

notify pgrst, 'reload schema';
