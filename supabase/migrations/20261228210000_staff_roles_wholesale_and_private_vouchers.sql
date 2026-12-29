-- Roles operativos separados del enum legacy store_role. Mantiene owner/admin/staff
-- como compatibilidad y permite asignar un rol funcional granular.
-- Ejecutar antes de 20261228220000_pos_role_views_and_availability.sql.
create table if not exists public.store_staff_profiles (
  store_id uuid not null references public.stores(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role_key text not null default 'cajero'
    check (role_key in ('admin','supervisor','cajero','inventario','contabilidad','domiciliario','auditor')),
  permissions jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (store_id, user_id)
);

create or replace function public.has_store_staff_permission(p_store_id uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select exists (
    select 1
    from public.store_members m
    where m.store_id = p_store_id
      and m.user_id = auth.uid()
      and m.role in ('owner','admin')
  )
  or exists (
    select 1
    from public.store_staff_profiles p
    where p.store_id = p_store_id
      and p.user_id = auth.uid()
      and p.active
      and (
        p.permissions @> jsonb_build_array(p_permission)
        or p.permissions @> jsonb_build_array('*')
      )
  );
$$;

create table if not exists public.wholesale_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid references auth.users(id),
  tax_id text not null default '',
  legal_name text not null,
  commercial_name text not null default '',
  status text not null default 'active'
    check (status in ('active','suspended','inactive')),
  credit_limit numeric(14,2) not null default 0 check (credit_limit >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wholesale_account_members (
  account_id uuid not null references public.wholesale_accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'buyer'
    check (role in ('owner','buyer','viewer')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (account_id, user_id)
);

create table if not exists public.wholesale_account_store_links (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.wholesale_accounts(id) on delete cascade,
  supplier_store_id uuid not null references public.stores(id) on delete cascade,
  status text not null default 'active' check (status in ('active','suspended','inactive')),
  price_list_key text not null default 'wholesale',
  credit_limit numeric(14,2) not null default 0 check (credit_limit >= 0),
  created_at timestamptz not null default now(),
  unique (account_id, supplier_store_id)
);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payment-vouchers',
  'payment-vouchers',
  false,
  10485760,
  array['image/jpeg','image/png','image/webp','application/pdf']::text[]
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.payment_vouchers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  sale_id uuid references public.sales(id) on delete cascade,
  payment_id uuid,
  storage_path text not null,
  original_name text not null default '',
  mime_type text not null default '',
  file_hash text not null default '',
  reference text not null default '',
  status text not null default 'pendiente_verificacion'
    check (status in ('pendiente_verificacion','conciliado','rechazado','anulado')),
  uploaded_by uuid references auth.users(id),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists payment_vouchers_store_status_idx
  on public.payment_vouchers(store_id,status);
create unique index if not exists payment_vouchers_store_hash_idx
  on public.payment_vouchers(store_id,file_hash)
  where file_hash <> '';

alter table public.store_staff_profiles enable row level security;
alter table public.wholesale_accounts enable row level security;
alter table public.wholesale_account_members enable row level security;
alter table public.wholesale_account_store_links enable row level security;
alter table public.payment_vouchers enable row level security;

drop policy if exists "store_staff_profiles_member_read" on public.store_staff_profiles;
create policy "store_staff_profiles_member_read"
on public.store_staff_profiles for select to authenticated
using (
  exists (
    select 1 from public.store_members m
    where m.store_id = store_staff_profiles.store_id
      and m.user_id = auth.uid()
  )
);

drop policy if exists "store_staff_profiles_admin_write" on public.store_staff_profiles;
create policy "store_staff_profiles_admin_write"
on public.store_staff_profiles for all to authenticated
using (
  exists (
    select 1 from public.store_members m
    where m.store_id = store_staff_profiles.store_id
      and m.user_id = auth.uid()
      and m.role in ('owner','admin')
  )
)
with check (
  exists (
    select 1 from public.store_members m
    where m.store_id = store_staff_profiles.store_id
      and m.user_id = auth.uid()
      and m.role in ('owner','admin')
  )
);

drop policy if exists "payment_vouchers_staff_insert" on public.payment_vouchers;
create policy "payment_vouchers_staff_insert"
on public.payment_vouchers for insert to authenticated
with check (
  uploaded_by = auth.uid()
  and exists (
    select 1 from public.store_members m
    where m.store_id = payment_vouchers.store_id
      and m.user_id = auth.uid()
  )
);

drop policy if exists "payment_vouchers_accounting_read" on public.payment_vouchers;
create policy "payment_vouchers_accounting_read"
on public.payment_vouchers for select to authenticated
using (
  public.has_store_staff_permission(store_id,'payments.reconcile')
  or public.has_store_staff_permission(store_id,'*')
);

drop policy if exists "payment_vouchers_accounting_update" on public.payment_vouchers;
create policy "payment_vouchers_accounting_update"
on public.payment_vouchers for update to authenticated
using (public.has_store_staff_permission(store_id,'payments.reconcile'))
with check (public.has_store_staff_permission(store_id,'payments.reconcile'));

drop policy if exists "payment_vouchers_uploader_bind_sale" on public.payment_vouchers;
create policy "payment_vouchers_uploader_bind_sale"
on public.payment_vouchers for update to authenticated
using (uploaded_by = auth.uid() and sale_id is null)
with check (uploaded_by = auth.uid());

drop policy if exists "payment_vouchers_object_insert" on storage.objects;
create policy "payment_vouchers_object_insert"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'payment-vouchers'
  and exists (
    select 1 from public.store_members m
    where m.store_id::text = (storage.foldername(name))[1]
      and m.user_id = auth.uid()
  )
);

drop policy if exists "payment_vouchers_object_accounting_read" on storage.objects;
create policy "payment_vouchers_object_accounting_read"
on storage.objects for select to authenticated
using (
  bucket_id = 'payment-vouchers'
  and public.has_store_staff_permission(
    nullif((storage.foldername(name))[1],'')::uuid,
    'payments.reconcile'
  )
);

drop policy if exists "payment_vouchers_object_delete" on storage.objects;
create policy "payment_vouchers_object_delete"
on storage.objects for delete to authenticated
using (
  bucket_id = 'payment-vouchers'
  and public.has_store_staff_permission(
    nullif((storage.foldername(name))[1],'')::uuid,
    'payments.reconcile'
  )
);

revoke all on public.store_staff_profiles, public.payment_vouchers from anon;
grant select,insert,update on public.store_staff_profiles to authenticated;
grant select,insert,update on public.payment_vouchers to authenticated;
revoke all on public.wholesale_accounts, public.wholesale_account_members, public.wholesale_account_store_links from anon,authenticated;

revoke all on function public.has_store_staff_permission(uuid,text) from public,anon;
grant execute on function public.has_store_staff_permission(uuid,text) to authenticated;

notify pgrst, 'reload schema';
