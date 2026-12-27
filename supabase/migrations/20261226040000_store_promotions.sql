create unique index if not exists products_store_id_id_uidx
  on public.products(store_id, id);

create table if not exists public.store_promotions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  product_id uuid,
  title text not null check (char_length(trim(title)) between 1 and 140),
  media_type text not null check (media_type in ('image', 'video')),
  media_url text not null,
  price_tiers jsonb not null default '[]'::jsonb
    check (jsonb_typeof(price_tiers) = 'array' and jsonb_array_length(price_tiers) between 1 and 20),
  whatsapp_copy text not null default '',
  active boolean not null default true,
  starts_at timestamptz,
  ends_at timestamptz,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, id),
  foreign key (store_id, product_id)
    references public.products(store_id, id) on delete set null (product_id)
);

create index if not exists store_promotions_public_order_idx
  on public.store_promotions(store_id, active, sort_order, created_at desc);

alter table public.store_promotions enable row level security;
revoke all on table public.store_promotions from public, anon, authenticated;
grant select, insert, update, delete on public.store_promotions to authenticated;

drop policy if exists "store_promotions_admin_select" on public.store_promotions;
drop policy if exists "store_promotions_member_select" on public.store_promotions;
drop policy if exists "store_promotions_staff_select" on public.store_promotions;
create policy "store_promotions_staff_select"
on public.store_promotions for select to authenticated
using ((select public.is_store_staff(store_id)));

drop policy if exists "store_promotions_admin_insert" on public.store_promotions;
create policy "store_promotions_admin_insert"
on public.store_promotions for insert to authenticated
with check ((select public.is_store_staff(store_id)));

drop policy if exists "store_promotions_admin_update" on public.store_promotions;
create policy "store_promotions_admin_update"
on public.store_promotions for update to authenticated
using ((select public.is_store_staff(store_id)))
with check ((select public.is_store_staff(store_id)));

drop policy if exists "store_promotions_admin_delete" on public.store_promotions;
create policy "store_promotions_admin_delete"
on public.store_promotions for delete to authenticated
using ((select public.is_store_staff(store_id)));

create or replace function public.get_public_promotions(p_store_slug text)
returns table (
  id uuid,
  product_sku text,
  product_name text,
  title text,
  media_type text,
  media_url text,
  price_tiers jsonb,
  whatsapp_copy text,
  sort_order integer,
  starts_at timestamptz,
  ends_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    promo.id,
    product.sku,
    product.name,
    promo.title,
    promo.media_type,
    promo.media_url,
    promo.price_tiers,
    promo.whatsapp_copy,
    promo.sort_order,
    promo.starts_at,
    promo.ends_at
  from public.store_promotions promo
  join public.stores store on store.id = promo.store_id
  left join public.products product
    on product.id = promo.product_id
    and product.store_id = promo.store_id
    and product.status = 'Activo'
  where store.slug = lower(trim(p_store_slug))
    and store.active = true
    and (store.active_until is null or store.active_until >= now())
    and promo.active = true
    and (promo.starts_at is null or promo.starts_at <= now())
    and (promo.ends_at is null or promo.ends_at > now())
  order by promo.sort_order, promo.created_at desc;
$$;

revoke all on function public.get_public_promotions(text) from public;
grant execute on function public.get_public_promotions(text) to anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'store-media',
  'store-media',
  true,
  52428800,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm']
)
on conflict (id) do update
set name = excluded.name,
    public = true,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "store_media_member_upload" on storage.objects;
create policy "store_media_member_upload"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'store-media'
  and public.is_store_staff(public.storage_store_id(name))
);

drop policy if exists "store_media_member_update" on storage.objects;
create policy "store_media_member_update"
on storage.objects for update to authenticated
using (
  bucket_id = 'store-media'
  and public.is_store_staff(public.storage_store_id(name))
)
with check (
  bucket_id = 'store-media'
  and public.is_store_staff(public.storage_store_id(name))
);

drop policy if exists "store_media_member_delete" on storage.objects;
create policy "store_media_member_delete"
on storage.objects for delete to authenticated
using (
  bucket_id = 'store-media'
  and public.is_store_staff(public.storage_store_id(name))
);

notify pgrst, 'reload schema';
