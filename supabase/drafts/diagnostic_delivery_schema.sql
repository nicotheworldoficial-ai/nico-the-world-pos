-- Consulta solo lectura para verificar el esquema de domicilios.
-- Ejecutar en SQL Editor de Supabase; no modifica datos ni estructura.

select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'deliveries', 'couriers', 'delivery_zones', 'delivery_fee_offers',
    'delivery_status_events', 'courier_invitations',
    'courier_settlement_adjustments'
  )
order by table_name;

select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'deliveries'
  and column_name in (
    'agreed_fee', 'payment_mode', 'cod_amount_collected',
    'settlement_status', 'customer_approved_at', 'payment_status',
    'ready_for_pickup_at'
  )
order by column_name;

select
  p.proname as rpc_name,
  pg_get_function_identity_arguments(p.oid) as arguments,
  pg_get_userbyid(p.proowner) as owner,
  p.prosecdef as security_definer
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'link_courier_email', 'create_courier_invitation',
    'accept_courier_invitation', 'revoke_courier_link', 'request_delivery_fee',
    'reply_delivery_fee', 'approve_delivery_fee',
    'confirm_delivery_payment', 'get_courier_period_summary',
    'request_courier_settlement_adjustment',
    'approve_courier_settlement'
  )
order by p.proname, arguments;

select
  routine_name,
  grantee,
  privilege_type
from information_schema.routine_privileges
where specific_schema = 'public'
  and routine_name in (
    'link_courier_email', 'create_courier_invitation',
    'accept_courier_invitation', 'revoke_courier_link', 'request_delivery_fee',
    'reply_delivery_fee', 'approve_delivery_fee',
    'confirm_delivery_payment', 'get_courier_period_summary',
    'request_courier_settlement_adjustment',
    'approve_courier_settlement'
  )
order by routine_name, grantee, privilege_type;

select
  tablename,
  rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in (
    'deliveries', 'couriers', 'delivery_zones', 'delivery_fee_offers',
    'delivery_status_events', 'courier_invitations',
    'courier_settlement_adjustments'
  )
order by tablename;

select
  schemaname,
  tablename,
  policyname,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename in (
    'deliveries', 'couriers', 'delivery_zones', 'delivery_fee_offers',
    'delivery_status_events', 'courier_invitations',
    'courier_settlement_adjustments'
  )
order by tablename, policyname;

select
  table_name,
  grantee,
  privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name in (
    'delivery_fee_offers', 'delivery_status_events',
    'courier_invitations', 'courier_settlement_adjustments'
  )
  and grantee in ('anon', 'authenticated')
order by table_name, grantee, privilege_type;
