begin;

create or replace function public.is_ntw_master()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from auth.users u
      where u.id = auth.uid()
        and lower(coalesce(u.email, '')) = 'nicotheworldoficial@gmail.com'
        and u.email_confirmed_at is not null
    );
$$;

create or replace function public.is_ntw_master_store(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select public.is_ntw_master()
    and exists (
      select 1
      from public.stores s
      where s.id = p_store_id
        and s.slug = 'nico-the-world'
    );
$$;

create or replace function public.is_store_member(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select auth.uid() is not null
    and (
      public.is_ntw_master_store(p_store_id)
      or exists (
        select 1
        from public.store_members sm
        where sm.store_id = p_store_id
          and sm.user_id = auth.uid()
      )
    );
$$;

create or replace function public.is_store_admin(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select auth.uid() is not null
    and (
      public.is_ntw_master_store(p_store_id)
      or exists (
        select 1
        from public.store_members sm
        where sm.store_id = p_store_id
          and sm.user_id = auth.uid()
          and sm.role in ('owner', 'admin')
      )
    );
$$;

revoke all on function public.is_ntw_master() from public, anon, authenticated;

revoke all on function public.is_ntw_master_store(uuid) from public, anon, authenticated;

revoke all on function public.is_store_member(uuid) from public, anon;
grant execute on function public.is_store_member(uuid) to authenticated;

revoke all on function public.is_store_admin(uuid) from public, anon;
grant execute on function public.is_store_admin(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
