create table if not exists public.courier_accounts (
  store_id uuid not null references public.stores(id) on delete cascade,
  courier_id uuid,
  user_id uuid not null references auth.users(id) on delete cascade,
  email text not null check (
    char_length(trim(email)) between 3 and 254
    and email = lower(trim(email))
  ),
  status text not null default 'pending'
    check (status in ('pending', 'active', 'revoked')),
  contact_phone text,
  alt_contact text,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (store_id, user_id),
  unique (store_id, courier_id),
  foreign key (store_id, courier_id)
    references public.couriers(store_id, id) on delete set null (courier_id)
);

create index if not exists courier_accounts_user_id_idx
  on public.courier_accounts(user_id);

alter table public.courier_accounts enable row level security;
revoke all on table public.courier_accounts from public, anon, authenticated, service_role;
grant select on table public.courier_accounts to authenticated;

drop policy if exists courier_accounts_select_self_or_store_admin
  on public.courier_accounts;
create policy courier_accounts_select_self_or_store_admin
on public.courier_accounts for select to authenticated
using (
  user_id = (select auth.uid())
  or (select public.is_store_admin(store_id))
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store_id uuid;
  v_store_name text;
  v_slug text;
  v_account_type text;
  v_email text;
  v_customer_name text;
  v_courier_store_slug text;
  v_invitation_hash text;
begin
  v_email := lower(coalesce(new.email, ''));
  perform set_config('ntw.auth_signup_user_id', new.id::text, true);
  perform set_config('ntw.auth_signup_email', v_email, true);
  v_account_type := lower(coalesce(new.raw_user_meta_data ->> 'account_type', 'business'));
  if v_email = 'ncodeworldoficial@gmail.com' then
    v_account_type := 'business';
  end if;

  if v_account_type = 'courier' then
    v_courier_store_slug := lower(trim(coalesce(new.raw_user_meta_data ->> 'courier_store_slug', '')));
    v_invitation_hash := lower(trim(coalesce(new.raw_user_meta_data ->> 'courier_invitation_hash', '')));
    if v_courier_store_slug = '' or v_invitation_hash !~ '^[0-9a-f]{64}$' then
      raise exception 'Se requiere una invitación válida de domiciliario';
    end if;

    select store.id into v_store_id
    from public.stores store
    join public.courier_invitations invitation on invitation.store_id = store.id
    where store.slug = v_courier_store_slug
      and store.active
      and (store.active_until is null or store.active_until >= now())
      and lower(invitation.email) = v_email
      and invitation.token_hash = v_invitation_hash
      and invitation.expires_at > now()
      and invitation.consumed_at is null
    limit 1;
    if v_store_id is null then
      raise exception 'La invitación de domiciliario no es válida o expiró';
    end if;

    insert into public.courier_accounts (store_id, user_id, email, status)
    values (v_store_id, new.id, v_email, 'pending')
    on conflict (store_id, user_id) do update
      set email = excluded.email,
          status = 'pending',
          updated_at = now();
    return new;
  end if;

  if v_account_type not in ('business', 'person') then
    raise exception 'Tipo de cuenta no válido';
  end if;

  insert into public.account_profiles (user_id, account_type)
  values (new.id, v_account_type)
  on conflict (user_id) do update set account_type = excluded.account_type;

  if v_account_type = 'person' then
    v_slug := lower(trim(coalesce(new.raw_user_meta_data ->> 'store_slug', '')));
    if v_slug = '' then
      raise exception 'Selecciona una tienda para crear la cuenta de cliente';
    end if;
    select id into v_store_id
    from public.stores
    where slug = v_slug
      and active = true
      and (active_until is null or active_until >= now());
    if v_store_id is null then
      raise exception 'La tienda seleccionada no está disponible';
    end if;
    v_customer_name := coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
      'Cliente'
    );
    insert into public.customer_accounts (store_id, user_id, display_name, phone)
    values (
      v_store_id,
      new.id,
      left(v_customer_name, 100),
      left(coalesce(trim(new.raw_user_meta_data ->> 'phone'), ''), 24)
    )
    on conflict (store_id, user_id) do update
      set display_name = excluded.display_name,
          phone = excluded.phone,
          updated_at = now();
    return new;
  end if;

  if v_email = 'ncodeworldoficial@gmail.com' then
    select id into v_store_id
    from public.stores
    where slug = 'nico-the-world'
      and active = true
    for update;
    if v_store_id is null then
      raise exception 'No existe la tienda maestra nico-the-world';
    end if;
    insert into public.store_members (store_id, user_id, role)
    values (v_store_id, new.id, 'owner')
    on conflict (store_id, user_id) do nothing;
    return new;
  end if;

  v_store_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'store_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    'Mi tienda'
  );
  v_slug := 'store-' || replace(substr(new.id::text, 1, 8), '-', '');
  insert into public.stores (slug, name)
  values (v_slug, v_store_name)
  on conflict (slug) do nothing
  returning id into v_store_id;
  if v_store_id is null then
    select id into v_store_id from public.stores where slug = v_slug;
  end if;
  insert into public.store_members (store_id, user_id, role)
  values (v_store_id, new.id, 'owner')
  on conflict (store_id, user_id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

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
  if lower(coalesce(new.email, '')) = 'ncodeworldoficial@gmail.com' then
    v_type := 'business';
  end if;

  if v_type = 'courier' then
    if not exists (
      select 1
      from public.courier_accounts account
      join public.stores store on store.id = account.store_id
      where account.user_id = new.id
        and account.email = lower(coalesce(new.email, ''))
        and account.status = 'pending'
        and store.slug = lower(trim(coalesce(new.raw_user_meta_data ->> 'courier_store_slug', '')))
    ) then
      raise exception 'La cuenta de domiciliario no corresponde a una invitación válida';
    end if;
    return new;
  end if;

  if v_type = 'business'
    and char_length(regexp_replace(coalesce(new.raw_user_meta_data ->> 'whatsapp', ''), '[^0-9]', '', 'g')) < 7 then
    raise exception 'WhatsApp es obligatorio para registrar un negocio';
  end if;
  if coalesce(new.raw_user_meta_data ->> 'consent_accepted', 'false') <> 'true'
    or v_type not in ('business', 'person')
    or v_terms is distinct from 'draft-colombia-v1'
    or v_privacy is distinct from 'draft-colombia-v1'
    or v_hash is null
    or v_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Acepta términos y aviso de privacidad para crear la cuenta';
  end if;
  insert into public.account_consents
    (user_id, account_type, terms_version, privacy_version, scope, text_hash)
  values (new.id, v_type, v_terms, v_privacy, left(coalesce(v_scope, ''), 100), v_hash);
  if v_type = 'business' then
    select member.store_id into v_store_id
    from public.store_members member
    where member.user_id = new.id and member.role = 'owner'
    order by member.created_at
    limit 1;
    if v_store_id is not null then
      insert into public.store_consents
        (store_id, owner_user_id, terms_version, privacy_version, scope, text_hash)
      values (v_store_id, new.id, v_terms, v_privacy, left(coalesce(v_scope, ''), 100), v_hash);
    end if;
  elsif v_type = 'person' then
    select store.id into v_store_id
    from public.stores store
    where store.slug = lower(trim(coalesce(new.raw_user_meta_data ->> 'store_slug', '')));
    if v_store_id is not null then
      insert into public.ecosystem_notifications
        (recipient_store_id, notification_type, payload)
      values (
        v_store_id,
        'person_registered',
        jsonb_build_object('account_type', 'person', 'status', 'registered')
      );
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.record_signup_consent() from public, anon, authenticated;
drop trigger if exists zz_ntw_record_signup_consent on auth.users;
create trigger zz_ntw_record_signup_consent
after insert on auth.users
for each row execute function public.record_signup_consent();

create or replace function public.accept_courier_invitation(
  p_store_slug text,
  p_invite_token text
)
returns table (courier_id uuid, store_slug text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, auth, extensions, pg_temp
as $$
declare
  v_store_id uuid;
  v_courier_id uuid;
  v_email text;
  v_auth_email text;
  v_invitation_hash text;
begin
  if auth.uid() is null then
    raise exception 'Autenticación requerida';
  end if;
  select store.id into v_store_id
  from public.stores store
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until > now());
  if v_store_id is null then
    raise exception 'Tienda no disponible';
  end if;

  select user_account.email into v_auth_email
  from auth.users user_account
  where user_account.id = auth.uid()
    and user_account.email_confirmed_at is not null;
  if v_auth_email is null then
    raise exception 'Confirma el correo antes de aceptar la invitación';
  end if;
  if lower(v_auth_email) = 'ncodeworldoficial@gmail.com' then
    raise exception 'La cuenta raíz NTW no puede vincularse como domiciliario';
  end if;

  v_invitation_hash := encode(digest(p_invite_token, 'sha256'), 'hex');
  select invitation.courier_id, invitation.email
  into v_courier_id, v_email
  from public.courier_invitations invitation
  where invitation.store_id = v_store_id
    and invitation.token_hash = v_invitation_hash
    and invitation.expires_at > now()
    and invitation.consumed_at is null
  for update;
  if v_courier_id is null or lower(v_email) is distinct from lower(v_auth_email) then
    raise exception 'Invitación no válida, expirada o usada';
  end if;

  update public.couriers courier
  set user_id = auth.uid(),
      active = true
  where courier.id = v_courier_id
    and courier.store_id = v_store_id
    and (courier.user_id is null or courier.user_id = auth.uid());
  if not found then
    raise exception 'Domiciliario no encontrado o vinculado a otra cuenta';
  end if;

  insert into public.courier_accounts as existing_account (
    store_id, courier_id, user_id, email, status, activated_at
  ) values (
    v_store_id, v_courier_id, auth.uid(), lower(v_auth_email), 'active', now()
  )
  on conflict (store_id, user_id) do update
    set courier_id = excluded.courier_id,
        email = excluded.email,
        status = 'active',
    activated_at = coalesce(existing_account.activated_at, now()),
        updated_at = now();

  update public.courier_invitations invitation
  set consumed_at = now()
  where invitation.store_id = v_store_id
    and invitation.courier_id = v_courier_id
    and invitation.token_hash = v_invitation_hash;
  return query select v_courier_id, lower(trim(p_store_slug));
end;
$$;

revoke all on function public.accept_courier_invitation(text, text) from public, anon, authenticated;
grant execute on function public.accept_courier_invitation(text, text) to authenticated;
