-- The admin policy already covers staff SELECT. Keeping a second SELECT
-- permissive policy makes RLS evaluate duplicate branches.
drop policy if exists "delivery_zones_staff_select" on public.delivery_zones;

notify pgrst, 'reload schema';
