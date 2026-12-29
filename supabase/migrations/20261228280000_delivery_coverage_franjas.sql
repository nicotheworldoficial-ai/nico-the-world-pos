alter table public.delivery_zones
  add column if not exists coverage_type text not null default 'distance'
    check (coverage_type in ('distance','corridor','excluded')),
  add column if not exists priority integer not null default 100 check (priority between 1 and 1000),
  add column if not exists radius_km numeric(8,2) not null default 5 check (radius_km >= 0),
  add column if not exists center_lat numeric(10,7),
  add column if not exists center_lng numeric(10,7),
  add column if not exists polygon_geojson jsonb,
  add column if not exists color text not null default '#22c55e',
  add column if not exists excluded boolean not null default false,
  add column if not exists courier_adjustment numeric(14,2) not null default 0 check (courier_adjustment >= 0);

alter table public.delivery_zones
  drop constraint if exists delivery_zones_center_coords_check,
  add constraint delivery_zones_center_coords_check
    check ((center_lat is null) = (center_lng is null));

drop function if exists public.get_public_delivery_options(text);
create or replace function public.get_public_delivery_options(p_store_slug text)
returns table (
  id uuid,
  name text,
  reference_price numeric,
  description text,
  included_distance_km numeric,
  distance_rate_per_km numeric,
  coverage_type text,
  priority integer,
  radius_km numeric,
  center_lat numeric,
  center_lng numeric,
  polygon_geojson jsonb,
  color text,
  excluded boolean,
  courier_adjustment numeric,
  pickup_address text,
  pickup_lat numeric,
  pickup_lng numeric
)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select
    zone.id,
    zone.name,
    zone.reference_price,
    zone.description,
    zone.included_distance_km,
    zone.distance_rate_per_km,
    zone.coverage_type,
    zone.priority,
    zone.radius_km,
    zone.center_lat,
    zone.center_lng,
    zone.polygon_geojson,
    zone.color,
    zone.excluded,
    zone.courier_adjustment,
    store.pickup_address,
    store.pickup_lat,
    store.pickup_lng
  from public.delivery_zones zone
  join public.stores store on store.id = zone.store_id
  where store.slug = lower(trim(p_store_slug))
    and store.active
    and (store.active_until is null or store.active_until >= now())
    and zone.active
  order by zone.priority, zone.name;
$$;

revoke all on function public.get_public_delivery_options(text) from public;
grant execute on function public.get_public_delivery_options(text) to anon, authenticated;

notify pgrst, 'reload schema';
