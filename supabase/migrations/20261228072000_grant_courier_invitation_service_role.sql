-- Lectura restringida para la Edge Function de invitaciones.
-- No modifica policies RLS ni concede acceso a anon/authenticated.
grant usage on schema public to service_role;

grant select (id, slug, name, logo_url) on public.stores to service_role;
grant select (id, name, store_id) on public.couriers to service_role;
grant select (store_id, user_id, role) on public.store_members to service_role;

do $$
begin
  if to_regclass('public.courier_invitations') is not null then
    execute 'grant select (id, store_id, courier_id, email, token_hash, expires_at, consumed_at) on public.courier_invitations to service_role';
  end if;
end
$$;
