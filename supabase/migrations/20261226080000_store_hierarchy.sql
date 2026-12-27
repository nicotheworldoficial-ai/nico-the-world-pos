alter table public.stores
  add column if not exists ecosystem_status text not null default 'active',
  add column if not exists ecosystem_parent_store_id uuid references public.stores(id) on delete set null,
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by uuid references auth.users(id) on delete set null,
  add column if not exists suspended_at timestamptz,
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references auth.users(id) on delete set null,
  add column if not exists activation_requested_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.stores'::regclass
      and conname = 'stores_ecosystem_status_check'
  ) then
    alter table public.stores add constraint stores_ecosystem_status_check
      check (ecosystem_status in ('pending', 'active', 'suspended', 'deleted'));
  end if;
end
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
    if not public.is_ntw_master() then
      raise exception 'Solo la cuenta maestra NTW POS puede cambiar el plan';
    end if;
    if new.plan = 'pro' and (new.plan_expires_at is null or new.plan_expires_at <= now()) then
      raise exception 'El plan Pro requiere una fecha de vencimiento futura';
    end if;
    if new.plan = 'standard' then
      new.plan_expires_at := null;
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

update public.stores
set ecosystem_status = 'active',
    approved_at = coalesce(approved_at, created_at, now()),
    active = true
where ecosystem_status = 'pending'
   or slug = 'nico-the-world';

update public.stores child
set ecosystem_parent_store_id = root.id
from public.stores root
where root.slug = 'nico-the-world'
  and child.slug <> root.slug
  and child.ecosystem_parent_store_id is null;

do $$
declare
  v_root_store_id uuid;
  v_root_user_id uuid;
begin
  select id into v_root_store_id from public.stores where slug='nico-the-world';
  select id into v_root_user_id from auth.users
  where lower(coalesce(email,''))='ncodeworldoficial@gmail.com'
    and email_confirmed_at is not null;
  if v_root_store_id is not null and v_root_user_id is not null then
    delete from public.store_members
    where user_id=v_root_user_id and store_id<>v_root_store_id;
    delete from public.customer_accounts where user_id=v_root_user_id;
    perform set_config('ntw.auth_signup_user_id',v_root_user_id::text,true);
    perform set_config('ntw.auth_signup_email','ncodeworldoficial@gmail.com',true);
    insert into public.account_profiles(user_id,account_type)
    values(v_root_user_id,'business')
    on conflict(user_id) do update set account_type='business';
    insert into public.store_members(store_id,user_id,role)
    values(v_root_store_id,v_root_user_id,'owner')
    on conflict(store_id,user_id) do update set role='owner';
  end if;
end;
$$;

create or replace function public.set_store_ecosystem_defaults()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_parent_id uuid;
  v_parent_slug text;
begin
  if new.slug = 'nico-the-world' then
    new.ecosystem_status := 'active';
    new.active := true;
    new.ecosystem_parent_store_id := null;
    return new;
  end if;
  if auth.uid() is not null then
    select pref.active_store_id into v_parent_id
    from public.account_preferences pref where pref.user_id = auth.uid();
    if v_parent_id is null then
      select m.store_id into v_parent_id from public.store_members m
      where m.user_id = auth.uid() order by m.created_at limit 1;
    end if;
    if v_parent_id is not null and not public.is_store_admin(v_parent_id) then
      v_parent_id := null;
    end if;
  end if;
  v_parent_slug := lower(trim(coalesce(current_setting('ntw.signup_parent_slug',true),'')));
  if v_parent_id is null and v_parent_slug <> '' then
    select id into v_parent_id from public.stores
    where slug=v_parent_slug and active
      and ecosystem_status='active'
      and (active_until is null or active_until > now());
  end if;
  if v_parent_id is null then
    select id into v_parent_id from public.stores where slug = 'nico-the-world';
  end if;
  if v_parent_id is null then
    raise exception 'No está configurado el ecosistema raíz nico-the-world';
  end if;
  new.ecosystem_parent_store_id := v_parent_id;
  new.ecosystem_status := 'pending';
  new.activation_requested_at := now();
  new.active := false;
  return new;
end;
$$;

create or replace function public.protect_store_ecosystem_fields()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if new.ecosystem_parent_store_id is distinct from old.ecosystem_parent_store_id then
    raise exception 'La tienda no puede cambiar de ecosistema desde una edición ordinaria';
  end if;
  if (
    new.ecosystem_status is distinct from old.ecosystem_status
    or new.approved_at is distinct from old.approved_at
    or new.approved_by is distinct from old.approved_by
    or new.suspended_at is distinct from old.suspended_at
    or new.deleted_at is distinct from old.deleted_at
    or new.deleted_by is distinct from old.deleted_by
    or new.active is distinct from old.active
  ) and current_setting('ntw.lifecycle_rpc',true) is distinct from 'true' then
    raise exception 'Usa el flujo autorizado de ciclo de vida';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_store_ecosystem_fields on public.stores;
create trigger protect_store_ecosystem_fields
before update on public.stores
for each row execute function public.protect_store_ecosystem_fields();

drop trigger if exists set_store_ecosystem_defaults on public.stores;
create trigger set_store_ecosystem_defaults
before insert on public.stores
for each row execute function public.set_store_ecosystem_defaults();

alter table public.stores
  add column if not exists facebook_url text,
  add column if not exists youtube_url text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.stores'::regclass
      and conname = 'stores_public_social_links_check'
  ) then
    alter table public.stores add constraint stores_public_social_links_check
      check (
        (facebook_url is null or facebook_url ~ '^https://[^[:space:]]+$')
        and (youtube_url is null or youtube_url ~ '^https://[^[:space:]]+$')
      );
  end if;
end
$$;

drop view if exists public.public_catalog;
create view public.public_catalog
with (security_invoker = true) as
select
  s.id as store_id,
  s.slug as store_slug,
  s.name as store_name,
  s.whatsapp,
  s.currency,
  s.logo_url,
  s.theme,
  s.primary_color,
  s.accent_color,
  s.footer,
  s.catalog_layout,
  s.payment_provider,
  jsonb_build_object(
    'account', coalesce(s.payment_config ->> 'account', ''),
    'instructions', coalesce(s.payment_config ->> 'instructions', ''),
    'receipt_whatsapp', case
      when jsonb_typeof(s.payment_config -> 'receipt_whatsapp') = 'boolean'
        then s.payment_config -> 'receipt_whatsapp'
      else 'true'::jsonb
    end
  ) as payment_config,
  p.sku, p.name, p.brand, p.category, p.variants, p.description,
  p.stock, p.min_stock, p.image_url, p.wholesale_price, p.retail_price,
  p.suggested_resale_price, p.status,
  s.brand_initials, s.store_layout, s.banner_title, s.banner_subtitle,
  s.require_customer_details, s.brand_heading_font, s.brand_texture_url,
  s.instagram_url, s.tiktok_url, s.facebook_url, s.youtube_url,
  case
    when s.payment_provider = 'bold'
      and (s.slug = 'nico-the-world' or (s.plan = 'pro' and s.plan_expires_at > now()))
      then s.public_payment_link
    else null
  end as public_payment_link
from public.stores s
left join public.products p on p.store_id = s.id
where s.active = true
  and s.ecosystem_status = 'active'
  and (s.active_until is null or s.active_until >= now())
  and (p.id is null or p.status = 'Activo');

revoke all on public.public_catalog from public, anon, authenticated;

drop function if exists public.get_public_catalog(text);
create function public.get_public_catalog(p_store_slug text)
returns table (
  store_id uuid, store_slug text, store_name text, whatsapp text, currency text, logo_url text,
  theme text, primary_color text, accent_color text, footer text, catalog_layout text,
  payment_provider text, payment_config jsonb, sku text, name text, brand text,
  category text, variants text, description text, stock integer, min_stock integer,
  image_url text, wholesale_price numeric, retail_price numeric,
  suggested_resale_price numeric, status text, brand_initials text, store_layout text,
  banner_title text, banner_subtitle text, require_customer_details boolean,
  brand_heading_font text, brand_texture_url text, instagram_url text, tiktok_url text,
  public_payment_link text, facebook_url text, youtube_url text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_store_slug is null or trim(p_store_slug) = '' then
    raise exception 'Slug de tienda requerido';
  end if;
  return query
  select
    s.id, s.slug, s.name, s.whatsapp, s.currency, s.logo_url, s.theme,
    s.primary_color, s.accent_color, s.footer, s.catalog_layout,
    s.payment_provider,
    jsonb_build_object(
      'account', coalesce(s.payment_config ->> 'account', ''),
      'instructions', coalesce(s.payment_config ->> 'instructions', ''),
      'receipt_whatsapp', case
        when jsonb_typeof(s.payment_config -> 'receipt_whatsapp') = 'boolean'
          then s.payment_config -> 'receipt_whatsapp'
        else 'true'::jsonb
      end
    ),
    p.sku, p.name, p.brand, p.category, p.variants, p.description,
    p.stock, p.min_stock, p.image_url, p.wholesale_price, p.retail_price,
    p.suggested_resale_price, p.status, s.brand_initials, s.store_layout,
    s.banner_title, s.banner_subtitle, s.require_customer_details,
    s.brand_heading_font, s.brand_texture_url, s.instagram_url, s.tiktok_url,
    case
      when s.payment_provider = 'bold'
        and (s.slug = 'nico-the-world' or (s.plan = 'pro' and s.plan_expires_at > now()))
        then s.public_payment_link
      else null
    end,
    s.facebook_url, s.youtube_url
  from public.stores s
  left join public.products p on p.store_id = s.id
  where s.slug = lower(trim(p_store_slug))
    and s.active = true
    and s.ecosystem_status = 'active'
    and (s.active_until is null or s.active_until >= now())
    and (p.id is null or p.status = 'Activo')
  order by p.name nulls first;
end;
$$;

revoke all on function public.get_public_catalog(text) from public;
grant execute on function public.get_public_catalog(text) to anon, authenticated;

create table if not exists public.account_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  active_store_id uuid references public.stores(id) on delete set null,
  updated_at timestamptz not null default now()
);

create or replace function public.set_initial_account_preference()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  insert into public.account_preferences(user_id,active_store_id)
  values(new.user_id,new.store_id)
  on conflict(user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists set_initial_account_preference on public.store_members;
create trigger set_initial_account_preference
after insert on public.store_members
for each row execute function public.set_initial_account_preference();

insert into public.account_preferences (user_id, active_store_id)
select distinct on (m.user_id) m.user_id, m.store_id
from public.store_members m
order by m.user_id, m.created_at
on conflict (user_id) do nothing;

update public.account_preferences pref
set active_store_id = root.id, updated_at = now()
from public.stores root, auth.users u
where root.slug = 'nico-the-world'
  and lower(coalesce(u.email, '')) = 'ncodeworldoficial@gmail.com'
  and pref.user_id = u.id;

create table if not exists public.store_purchase_relationships (
  id uuid primary key default gen_random_uuid(),
  buyer_store_id uuid not null references public.stores(id) on delete cascade,
  supplier_store_id uuid not null references public.stores(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'active', 'suspended', 'rejected')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  suspended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (buyer_store_id, supplier_store_id),
  check (buyer_store_id <> supplier_store_id)
);

create index if not exists store_purchase_relationships_buyer_idx
  on public.store_purchase_relationships (buyer_store_id, status);
create index if not exists store_purchase_relationships_supplier_idx
  on public.store_purchase_relationships (supplier_store_id, status);

create table if not exists public.account_consents (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  account_type text not null check (account_type in ('business', 'person')),
  terms_version text not null,
  privacy_version text not null,
  scope text not null,
  text_hash text not null check (text_hash ~ '^[0-9a-f]{64}$'),
  accepted_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.store_consents (
  id bigint generated always as identity primary key,
  store_id uuid not null references public.stores(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  terms_version text not null,
  privacy_version text not null,
  scope text not null,
  text_hash text not null check (text_hash ~ '^[0-9a-f]{64}$'),
  accepted_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create or replace function public.record_signup_consent()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_type text := lower(coalesce(new.raw_user_meta_data ->> 'account_type', 'business'));
  v_terms text := new.raw_user_meta_data ->> 'terms_version';
  v_privacy text := new.raw_user_meta_data ->> 'privacy_version';
  v_scope text := new.raw_user_meta_data ->> 'consent_scope';
  v_hash text := new.raw_user_meta_data ->> 'consent_text_hash';
  v_store_id uuid;
begin
  if lower(coalesce(new.email,'')) = 'ncodeworldoficial@gmail.com' then
    v_type := 'business';
  end if;
  if v_type = 'business'
    and char_length(regexp_replace(coalesce(new.raw_user_meta_data ->> 'whatsapp',''), '[^0-9]', '', 'g')) < 7 then
    raise exception 'WhatsApp es obligatorio para registrar un negocio';
  end if;
  if coalesce(new.raw_user_meta_data ->> 'consent_accepted','false') <> 'true'
    or v_type not in ('business', 'person')
    or v_terms is distinct from 'draft-colombia-v1'
    or v_privacy is distinct from 'draft-colombia-v1'
    or v_hash is null
    or v_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Acepta términos y aviso de privacidad para crear la cuenta';
  end if;
  insert into public.account_consents
    (user_id,account_type,terms_version,privacy_version,scope,text_hash)
  values (new.id,v_type,v_terms,v_privacy,left(coalesce(v_scope,''),100),v_hash);
  if v_type = 'business' then
    select m.store_id into v_store_id from public.store_members m
    where m.user_id=new.id and m.role='owner'
    order by m.created_at limit 1;
    if v_store_id is not null then
      insert into public.store_consents
        (store_id,owner_user_id,terms_version,privacy_version,scope,text_hash)
      values (v_store_id,new.id,v_terms,v_privacy,left(coalesce(v_scope,''),100),v_hash);
    end if;
  elsif v_type = 'person' then
    select s.id into v_store_id from public.stores s
    where s.slug=lower(trim(coalesce(new.raw_user_meta_data ->> 'store_slug','')));
    if v_store_id is not null then
      insert into public.ecosystem_notifications
        (recipient_store_id,notification_type,payload)
      values (
        v_store_id,
        'person_registered',
        jsonb_build_object('account_type','person','status','registered')
      );
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists zz_ntw_record_signup_consent on auth.users;
create trigger zz_ntw_record_signup_consent
after insert on auth.users
for each row execute function public.record_signup_consent();

create table if not exists public.ecosystem_lifecycle (
  id bigint generated always as identity primary key,
  store_id uuid not null references public.stores(id) on delete cascade,
  previous_status text,
  new_status text not null
    check (new_status in ('pending', 'active', 'suspended', 'deleted')),
  reason text not null default '',
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.ecosystem_notifications (
  id bigint generated always as identity primary key,
  recipient_store_id uuid not null references public.stores(id) on delete cascade,
  subject_store_id uuid references public.stores(id) on delete set null,
  notification_type text not null,
  payload jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  check (jsonb_typeof(payload) = 'object')
);

insert into public.ecosystem_lifecycle (store_id, previous_status, new_status, reason)
select id, null, ecosystem_status, 'Estado inicial preservado por la migración 080000.'
from public.stores s
where not exists (
  select 1 from public.ecosystem_lifecycle e
  where e.store_id=s.id and e.previous_status is null
);

create or replace function public.prevent_root_membership_outside_ntw()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if exists (
    select 1 from auth.users u
    where u.id=new.user_id
      and lower(coalesce(u.email,''))='ncodeworldoficial@gmail.com'
  ) and not exists (
    select 1 from public.stores s
    where s.id=new.store_id and s.slug='nico-the-world'
  ) then
    raise exception 'La cuenta raíz NTW no puede pertenecer a tiendas de terceros';
  end if;
  return new;
end;
$$;

drop trigger if exists prevent_root_membership_outside_ntw on public.store_members;
create trigger prevent_root_membership_outside_ntw
before insert or update on public.store_members
for each row execute function public.prevent_root_membership_outside_ntw();

create or replace function public.capture_signup_parent()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_parent_slug text := lower(trim(coalesce(new.raw_user_meta_data ->> 'parent_store_slug','')));
begin
  if v_parent_slug <> '' and exists (
    select 1 from public.stores s
    where s.slug=v_parent_slug and s.active and s.ecosystem_status='active'
  ) then
    perform set_config('ntw.signup_parent_slug',v_parent_slug,true);
  else
    perform set_config('ntw.signup_parent_slug','',true);
  end if;
  return new;
end;
$$;

drop trigger if exists aa_ntw_capture_signup_parent on auth.users;
create trigger aa_ntw_capture_signup_parent
before insert on auth.users
for each row execute function public.capture_signup_parent();

create or replace function public.notify_new_ecosystem_store()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if new.ecosystem_parent_store_id is not null then
    insert into public.ecosystem_notifications
      (recipient_store_id, subject_store_id, notification_type, payload)
    values (
      new.ecosystem_parent_store_id,
      new.id,
      'business_registered',
      jsonb_build_object(
        'store_slug', new.slug,
        'store_name', new.name,
        'status', new.ecosystem_status,
        'plan', new.plan
      )
    );
  end if;
  return new;
end;
$$;

drop trigger if exists notify_new_ecosystem_store on public.stores;
create trigger notify_new_ecosystem_store
after insert on public.stores
for each row execute function public.notify_new_ecosystem_store();

insert into public.ecosystem_notifications
  (recipient_store_id, subject_store_id, notification_type, payload)
select child.ecosystem_parent_store_id, child.id, 'business_registered',
  jsonb_build_object(
    'store_slug', child.slug,
    'store_name', child.name,
    'status', child.ecosystem_status,
    'plan', child.plan
  )
from public.stores child
where child.ecosystem_status = 'pending'
  and child.ecosystem_parent_store_id is not null
  and not exists (
    select 1 from public.ecosystem_notifications n
    where n.subject_store_id = child.id
      and n.notification_type = 'business_registered'
  );

alter table public.account_preferences enable row level security;
alter table public.store_purchase_relationships enable row level security;
alter table public.account_consents enable row level security;
alter table public.store_consents enable row level security;
alter table public.ecosystem_lifecycle enable row level security;
alter table public.ecosystem_notifications enable row level security;

drop policy if exists account_preferences_select_self on public.account_preferences;
create policy account_preferences_select_self
  on public.account_preferences for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists account_preferences_insert_self on public.account_preferences;
create policy account_preferences_insert_self
  on public.account_preferences for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (
      active_store_id is null
      or public.is_store_member(active_store_id)
    )
  );
drop policy if exists account_preferences_update_self on public.account_preferences;
create policy account_preferences_update_self
  on public.account_preferences for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and (
      active_store_id is null
      or public.is_store_member(active_store_id)
    )
  );

drop policy if exists store_purchase_relationships_select_participant on public.store_purchase_relationships;
create policy store_purchase_relationships_select_participant
  on public.store_purchase_relationships for select to authenticated
  using (
    public.is_store_admin(buyer_store_id)
    or public.is_store_admin(supplier_store_id)
  );
drop policy if exists store_purchase_relationships_insert_buyer on public.store_purchase_relationships;
drop policy if exists store_purchase_relationships_update_participant on public.store_purchase_relationships;

drop policy if exists account_consents_select_self on public.account_consents;
create policy account_consents_select_self
  on public.account_consents for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists store_consents_select_member on public.store_consents;
create policy store_consents_select_member
  on public.store_consents for select to authenticated
  using (public.is_store_admin(store_id));

drop policy if exists ecosystem_lifecycle_select_member on public.ecosystem_lifecycle;
create policy ecosystem_lifecycle_select_member
  on public.ecosystem_lifecycle for select to authenticated
  using (public.is_store_admin(store_id));
drop policy if exists ecosystem_notifications_select_recipient on public.ecosystem_notifications;
create policy ecosystem_notifications_select_recipient
  on public.ecosystem_notifications for select to authenticated
  using (public.is_store_admin(recipient_store_id));
drop policy if exists ecosystem_notifications_update_recipient on public.ecosystem_notifications;
create policy ecosystem_notifications_update_recipient
  on public.ecosystem_notifications for update to authenticated
  using (public.is_store_admin(recipient_store_id))
  with check (public.is_store_admin(recipient_store_id));

revoke all on public.account_preferences, public.store_purchase_relationships,
  public.account_consents, public.store_consents, public.ecosystem_lifecycle,
  public.ecosystem_notifications from public, anon, authenticated;
grant select, insert, update on public.account_preferences to authenticated;
grant select on public.account_consents, public.store_consents, public.ecosystem_lifecycle to authenticated;
grant select, update (read_at) on public.ecosystem_notifications to authenticated;

create or replace function public.is_ntw_master()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1 from auth.users u
      where u.id = auth.uid()
        and lower(coalesce(u.email, '')) = 'ncodeworldoficial@gmail.com'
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
      select 1 from public.stores s
      where s.id = p_store_id and s.slug = 'nico-the-world'
    );
$$;

create or replace function public.resolve_user_context()
returns table (
  account_type text,
  active_store_id uuid,
  active_store_slug text,
  membership_role text,
  is_root boolean,
  plan text,
  plan_expires_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_account_type text;
  v_store_id uuid;
  v_role text;
begin
  if v_user_id is null then
    raise exception 'Autenticación requerida';
  end if;
  select p.account_type into v_account_type
  from public.account_profiles p where p.user_id = v_user_id;
  if public.is_ntw_master() then
    select s.id into v_store_id from public.stores s where s.slug = 'nico-the-world';
    v_account_type := 'business';
  else
    select pref.active_store_id into v_store_id
    from public.account_preferences pref where pref.user_id = v_user_id;
    if v_store_id is null or not public.is_store_member(v_store_id) then
      select m.store_id into v_store_id
      from public.store_members m
      join public.stores s on s.id = m.store_id
      where m.user_id = v_user_id
        and s.ecosystem_status = 'active'
        and (s.active_until is null or s.active_until > now())
      order by m.created_at
      limit 1;
    end if;
    if v_store_id is null and v_account_type = 'business' then
      select m.store_id into v_store_id
      from public.store_members m
      where m.user_id = v_user_id
      order by m.created_at limit 1;
    end if;
  end if;
  if v_store_id is not null then
    select m.role::text into v_role
    from public.store_members m
    where m.store_id = v_store_id and m.user_id = v_user_id;
  end if;
  return query
  select
    coalesce(v_account_type, 'person'),
    s.id,
    s.slug,
    v_role,
    public.is_ntw_master(),
    case when public.is_ntw_master() then 'pro'
      when s.plan = 'pro' and s.plan_expires_at > now() then 'pro'
      else 'standard' end,
    s.plan_expires_at
  from (select 1) seed
  left join public.stores s on s.id = v_store_id;
end;
$$;

create or replace function public.can_place_order(
  p_store_slug text,
  p_sale_type text,
  p_buyer_store_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_supplier_id uuid;
  v_root boolean := public.is_ntw_master();
begin
  if auth.uid() is null then return false; end if;
  if p_sale_type is null or p_sale_type not in ('Detal','Mayorista') then return false; end if;
  select s.id into v_supplier_id
  from public.stores s
  where s.slug = lower(trim(p_store_slug))
    and s.active
    and s.ecosystem_status = 'active'
    and (s.active_until is null or s.active_until > now());
  if v_supplier_id is null then return false; end if;
  if v_root and exists (
    select 1 from public.stores s
    where s.id=v_supplier_id and s.slug='nico-the-world'
  ) then return false; end if;
  if p_sale_type = 'Detal' then
    return exists (
      select 1 from public.customer_accounts a
      where a.user_id = auth.uid() and a.store_id = v_supplier_id
    );
  end if;
  if p_sale_type <> 'Mayorista' or p_buyer_store_id is null then return false; end if;
  if p_buyer_store_id = v_supplier_id or v_root then return false; end if;
  return public.is_store_admin(p_buyer_store_id)
    and exists (
      select 1 from public.stores buyer
      where buyer.id=p_buyer_store_id
        and buyer.active
        and buyer.ecosystem_status='active'
        and (buyer.active_until is null or buyer.active_until > now())
    )
    and exists (
      select 1 from public.store_purchase_relationships r
      where r.buyer_store_id = p_buyer_store_id
        and r.supplier_store_id = v_supplier_id
        and r.status = 'active'
    );
end;
$$;

create or replace function public.enforce_authenticated_store_quote_order()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_slug text;
  v_buyer_store_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión o regístrate para enviar un pedido';
  end if;
  select slug into v_slug from public.stores where id = new.store_id;
  if new.sale_type = 'Detal' then
    if not exists (
      select 1 from public.customer_accounts a
      where a.store_id = new.store_id and a.user_id = auth.uid()
    ) then
      raise exception 'Inicia sesión como Persona para comprar al detal';
    end if;
  elsif new.sale_type = 'Mayorista' then
    if public.is_ntw_master() then
      raise exception 'La cuenta raíz no puede comprar a proveedores';
    end if;
    select active_store_id into v_buyer_store_id
    from public.account_preferences where user_id = auth.uid();
    if v_buyer_store_id is null or not public.can_place_order(v_slug, 'Mayorista', v_buyer_store_id) then
      raise exception 'Se requiere un negocio activo y un vínculo aprobado con este proveedor';
    end if;
  else
    raise exception 'Tipo de compra no permitido';
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_authenticated_store_quote_order on public.store_quotes;
create trigger enforce_authenticated_store_quote_order
before insert on public.store_quotes
for each row execute function public.enforce_authenticated_store_quote_order();

revoke all on function public.submit_store_quote(text,text,text,text,jsonb,text) from anon, public;
grant execute on function public.submit_store_quote(text,text,text,text,jsonb,text) to authenticated;
revoke all on function public.create_public_delivery(text,text,text,text,jsonb,text,text,uuid,text,numeric,numeric,text) from anon, public;
grant execute on function public.create_public_delivery(text,text,text,text,jsonb,text,text,uuid,text,numeric,numeric,text) to authenticated;

create or replace function public.get_active_supplier(p_buyer_store_id uuid)
returns table (supplier_store_id uuid, supplier_slug text, supplier_name text)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_store_admin(p_buyer_store_id) then
    raise exception 'Acceso de negocio requerido';
  end if;
  return query
  select s.id, s.slug, s.name
  from public.store_purchase_relationships r
  join public.stores s on s.id = r.supplier_store_id
  where r.buyer_store_id = p_buyer_store_id
    and r.status = 'active'
    and s.ecosystem_status = 'active'
  order by s.slug;
end;
$$;

create or replace function public.set_active_store(p_store_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_store_member(p_store_id) then
    raise exception 'La cuenta no pertenece a esta tienda';
  end if;
  insert into public.account_preferences (user_id, active_store_id, updated_at)
  values (auth.uid(), p_store_id, now())
  on conflict (user_id) do update
    set active_store_id = excluded.active_store_id, updated_at = now();
end;
$$;

create or replace function public.request_purchase_relationship(
  p_supplier_slug text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_buyer_id uuid;
  v_supplier_id uuid;
  v_relationship_id uuid;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if public.is_ntw_master() then raise exception 'La cuenta raíz no puede comprar a proveedores'; end if;
  select pref.active_store_id into v_buyer_id
  from public.account_preferences pref where pref.user_id = auth.uid();
  if v_buyer_id is null then
    select m.store_id into v_buyer_id from public.store_members m
    where m.user_id = auth.uid() order by m.created_at limit 1;
  end if;
  if v_buyer_id is null or not public.is_store_admin(v_buyer_id) then
    raise exception 'Selecciona un negocio propio';
  end if;
  if exists(select 1 from public.stores s where s.id=v_buyer_id and s.slug='nico-the-world') then
    raise exception 'La cuenta raíz no puede ser compradora';
  end if;
  select id into v_supplier_id
  from public.stores
  where slug = lower(trim(p_supplier_slug))
    and ecosystem_status = 'active'
    and active;
  if v_supplier_id is null or v_supplier_id = v_buyer_id then
    raise exception 'Proveedor no disponible o vínculo propio no permitido';
  end if;
  if not exists (
    select 1 from public.stores b
    where b.id=v_buyer_id and b.active and b.ecosystem_status='active'
  ) then
    raise exception 'El negocio comprador aún no está activo';
  end if;
  insert into public.store_purchase_relationships as current_link
    (buyer_store_id, supplier_store_id, requested_by)
  values (v_buyer_id, v_supplier_id, auth.uid())
  on conflict (buyer_store_id, supplier_store_id)
  do update set
    status = case
    when current_link.status = 'active' then 'active'
      else 'pending'
    end,
    requested_by = excluded.requested_by,
    updated_at = now()
  returning id into v_relationship_id;
  insert into public.ecosystem_notifications
    (recipient_store_id,subject_store_id,notification_type,payload)
  select v_supplier_id,v_buyer_id,'supplier_link_requested',
    jsonb_build_object('store_slug',b.slug,'store_name',b.name,'status','pending')
  from public.stores b where b.id=v_buyer_id;
  return v_relationship_id;
end;
$$;

create or replace function public.get_store_purchase_relationships()
returns table (
  relationship_id uuid,
  buyer_store_id uuid,
  buyer_slug text,
  buyer_name text,
  supplier_store_id uuid,
  supplier_slug text,
  supplier_name text,
  status text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_root boolean := public.is_ntw_master();
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if v_root then
    select id into v_store_id from public.stores where slug='nico-the-world';
  else
    select active_store_id into v_store_id from public.account_preferences
    where user_id=auth.uid();
    if v_store_id is null or not public.is_store_admin(v_store_id) then
      raise exception 'Se requiere acceso de administrador';
    end if;
  end if;
  return query
  select r.id,r.buyer_store_id,b.slug,b.name,r.supplier_store_id,s.slug,s.name,r.status,r.created_at
  from public.store_purchase_relationships r
  join public.stores b on b.id=r.buyer_store_id
  join public.stores s on s.id=r.supplier_store_id
  where (v_root and r.supplier_store_id=v_store_id)
     or (not v_root and (r.buyer_store_id=v_store_id or r.supplier_store_id=v_store_id))
  order by r.created_at desc;
end;
$$;

create or replace function public.set_purchase_relationship_status(
  p_relationship_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_relationship public.store_purchase_relationships%rowtype;
begin
  if p_status not in ('active', 'suspended', 'rejected') then
    raise exception 'Estado de relación no válido';
  end if;
  select * into v_relationship from public.store_purchase_relationships
  where id = p_relationship_id for update;
  if not found then raise exception 'Vínculo comercial no encontrado'; end if;
  if not (
    public.is_ntw_master() and v_relationship.supplier_store_id = (
      select id from public.stores where slug='nico-the-world'
    )
  ) and not public.is_store_admin(v_relationship.supplier_store_id) then
    raise exception 'Solo el proveedor puede aprobar o suspender el vínculo';
  end if;
  update public.store_purchase_relationships
  set status = p_status,
      approved_by = case when p_status='active' then auth.uid() else approved_by end,
      approved_at = case when p_status='active' then now() else approved_at end,
      suspended_at = case when p_status='suspended' then now() else null end,
      updated_at = now()
  where id = p_relationship_id;
  insert into public.ecosystem_notifications
    (recipient_store_id,subject_store_id,notification_type,payload)
  select v_relationship.buyer_store_id,v_relationship.supplier_store_id,
    'supplier_link_status_changed',
    jsonb_build_object('store_slug',s.slug,'store_name',s.name,'status',p_status)
  from public.stores s where s.id=v_relationship.supplier_store_id;
end;
$$;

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
  v_old_status text;
  v_slug text;
  v_parent_id uuid;
  v_root_store_id uuid;
begin
  select id into v_root_store_id from public.stores where slug='nico-the-world';
  if not exists (
    select 1 from public.stores managed
    where managed.id = p_store_id
      and (
        (public.is_ntw_master() and managed.ecosystem_parent_store_id = v_root_store_id)
        or managed.ecosystem_parent_store_id in (
          select member.store_id from public.store_members member
          where member.user_id = auth.uid() and member.role = 'owner'
        )
      )
  ) then
    raise exception 'Solo el dueño del ecosistema correspondiente puede cambiar este estado';
  end if;
  if p_status not in ('active', 'suspended', 'deleted') then
    raise exception 'Estado de ecosistema no válido';
  end if;
  select ecosystem_status, slug, ecosystem_parent_store_id
    into v_old_status, v_slug, v_parent_id
  from public.stores where id=p_store_id for update;
  if not found then raise exception 'Tienda no encontrada'; end if;
  if v_slug='nico-the-world' and p_status <> 'active' then
    raise exception 'La tienda raíz no se puede suspender ni eliminar desde este flujo';
  end if;
  perform set_config('ntw.lifecycle_rpc','true',true);
  update public.stores set ecosystem_status=p_status,
    approved_at=case when p_status='active' then coalesce(approved_at,now()) else approved_at end,
    approved_by=case when p_status='active' then auth.uid() else approved_by end,
    suspended_at=case when p_status='suspended' then now() else null end,
    deleted_at=case when p_status='deleted' then now() else null end,
    deleted_by=case when p_status='deleted' then auth.uid() else null end,
    active=(p_status='active')
  where id=p_store_id;
  insert into public.ecosystem_lifecycle
    (store_id, previous_status, new_status, reason, actor_user_id)
  values (p_store_id, v_old_status, p_status, left(coalesce(p_reason,''),1000), auth.uid());
  if v_parent_id is not null then
    insert into public.ecosystem_notifications
      (recipient_store_id,subject_store_id,notification_type,payload)
    values (
      v_parent_id,
      p_store_id,
      'business_status_changed',
      jsonb_build_object('store_slug',v_slug,'status',p_status)
    );
  end if;
end;
$$;

create or replace function public.get_ecosystem_stores()
returns table (
  store_id uuid,
  store_slug text,
  store_name text,
  ecosystem_status text,
  plan text,
  plan_expires_at timestamptz,
  approved_at timestamptz,
  active_member_count bigint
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
    select id into v_owner_store_id from public.stores where slug='nico-the-world';
  else
    select pref.active_store_id into v_owner_store_id
    from public.account_preferences pref where pref.user_id=auth.uid();
    if v_owner_store_id is null or not public.is_store_admin(v_owner_store_id) then
      raise exception 'Selecciona una tienda administrada por esta cuenta';
    end if;
  end if;
  return query
  select child.id, child.slug, child.name, child.ecosystem_status,
    child.plan, child.plan_expires_at, child.approved_at,
    (select count(*) from public.store_members m where m.store_id=child.id)
  from public.stores child
  where child.ecosystem_parent_store_id = v_owner_store_id
  order by child.created_at desc;
end;
$$;

create or replace function public.resolve_public_store_context(p_store_slug text)
returns table (store_id uuid, store_slug text, store_name text)
language sql
stable
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
  select s.id,s.slug,s.name
  from public.stores s
  where s.slug=lower(trim(p_store_slug))
    and s.active and s.ecosystem_status='active'
    and (s.active_until is null or s.active_until > now());
$$;

create or replace function public.accept_account_consent(
  p_account_type text,
  p_terms_version text,
  p_privacy_version text,
  p_scope text,
  p_text_hash text
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_id bigint;
begin
  if auth.uid() is null then raise exception 'Autenticación requerida'; end if;
  if p_account_type not in ('business','person') then raise exception 'Tipo de cuenta inválido'; end if;
  if p_text_hash !~ '^[0-9a-f]{64}$' then raise exception 'Hash de consentimiento inválido'; end if;
  insert into public.account_consents
    (user_id,account_type,terms_version,privacy_version,scope,text_hash)
  values (auth.uid(),p_account_type,p_terms_version,p_privacy_version,left(p_scope,100),p_text_hash)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.accept_store_consent(
  p_store_id uuid,
  p_terms_version text,
  p_privacy_version text,
  p_scope text,
  p_text_hash text
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_id bigint;
begin
  if auth.uid() is null or not public.is_store_admin(p_store_id) then
    raise exception 'Se requiere ser administrador de la tienda';
  end if;
  if p_text_hash !~ '^[0-9a-f]{64}$' then raise exception 'Hash de consentimiento inválido'; end if;
  insert into public.store_consents
    (store_id,owner_user_id,terms_version,privacy_version,scope,text_hash)
  values (p_store_id,auth.uid(),p_terms_version,p_privacy_version,left(p_scope,100),p_text_hash)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.submit_ecosystem_notification(
  p_recipient_store_id uuid,
  p_subject_store_id uuid,
  p_type text,
  p_payload jsonb default '{}'::jsonb
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare v_id bigint;
begin
  if not public.is_ntw_master() then raise exception 'Acceso de plataforma requerido'; end if;
  insert into public.ecosystem_notifications
    (recipient_store_id,subject_store_id,notification_type,payload)
  values (p_recipient_store_id,p_subject_store_id,left(p_type,80),
    jsonb_strip_nulls(jsonb_build_object(
      'store_slug',p_payload->>'store_slug',
      'store_name',p_payload->>'store_name',
      'status',p_payload->>'status',
      'plan',p_payload->>'plan'
    )))
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.resolve_user_context() from public, anon;
revoke all on function public.can_place_order(text,text,uuid) from public, anon;
revoke all on function public.get_active_supplier(uuid) from public, anon;
revoke all on function public.get_store_purchase_relationships() from public, anon;
revoke all on function public.set_active_store(uuid) from public, anon;
revoke all on function public.request_purchase_relationship(text) from public, anon;
revoke all on function public.set_purchase_relationship_status(uuid,text) from public, anon;
revoke all on function public.set_store_ecosystem_status(uuid,text,text) from public, anon;
revoke all on function public.get_ecosystem_stores() from public, anon;
revoke all on function public.resolve_public_store_context(text) from public;
revoke all on function public.accept_account_consent(text,text,text,text,text) from public, anon;
revoke all on function public.submit_ecosystem_notification(uuid,uuid,text,jsonb) from public, anon;
revoke all on function public.accept_store_consent(uuid,text,text,text,text) from public, anon;
revoke all on function public.set_store_ecosystem_defaults() from public, anon, authenticated;
revoke all on function public.notify_new_ecosystem_store() from public, anon, authenticated;
revoke all on function public.record_signup_consent() from public, anon, authenticated;
revoke all on function public.enforce_authenticated_store_quote_order() from public, anon, authenticated;
revoke all on function public.protect_store_ecosystem_fields() from public, anon, authenticated;
revoke all on function public.capture_signup_parent() from public, anon, authenticated;
revoke all on function public.set_initial_account_preference() from public, anon, authenticated;
revoke all on function public.prevent_root_membership_outside_ntw() from public, anon, authenticated;
grant execute on function public.resolve_user_context() to authenticated;
grant execute on function public.can_place_order(text,text,uuid) to authenticated;
grant execute on function public.get_active_supplier(uuid) to authenticated;
grant execute on function public.get_store_purchase_relationships() to authenticated;
grant execute on function public.set_active_store(uuid) to authenticated;
grant execute on function public.request_purchase_relationship(text) to authenticated;
grant execute on function public.set_purchase_relationship_status(uuid,text) to authenticated;
grant execute on function public.set_store_ecosystem_status(uuid,text,text) to authenticated;
grant execute on function public.get_ecosystem_stores() to authenticated;
grant execute on function public.resolve_public_store_context(text) to anon, authenticated;
grant execute on function public.accept_account_consent(text,text,text,text,text) to authenticated;
grant execute on function public.submit_ecosystem_notification(uuid,uuid,text,jsonb) to authenticated;
grant execute on function public.accept_store_consent(uuid,text,text,text,text) to authenticated;

notify pgrst, 'reload schema';
