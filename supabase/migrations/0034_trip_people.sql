-- flawless 0034: where everyone on a trip is, on one map (run after 0033).
--
-- Sharing is opt-in, person by person: each person turns it on for themselves, on
-- their own phone, and can turn it off at any time. Only the people on that trip see
-- it (not the admin of the app, unless they are on the trip too).
--
-- What it adds:
--   * public.trip_locations: one row per person per trip, their latest spot only (no
--     history). Nobody reads or writes the table directly; it goes through the three
--     functions below. When someone leaves the trip, their row goes with them.
--   * public.trip_share_location(trip, lat, lng, accuracy): "here I am now", for the
--     signed-in person on a trip they belong to. It replaces their last spot. Refused
--     once the trip has ended (a day after its last day).
--   * public.trip_stop_sharing(trip): removes the signed-in person's spot.
--   * public.trip_people(trip): the people on the trip, each with their latest spot when
--     they shared one in the last 24 hours, for people on that trip only. Spots older
--     than 24 hours are not shown and are deleted on the next share.
--
-- Safe to run again.

create table if not exists public.trip_locations (
  activity_id uuid not null,
  user_id     uuid not null,
  lat         double precision not null check (lat between -90 and 90),
  lng         double precision not null check (lng between -180 and 180),
  accuracy_m  integer check (accuracy_m between 0 and 100000),
  updated_at  timestamptz not null default now(),
  primary key (activity_id, user_id),
  -- Gone when the person is taken off the trip, or the trip is deleted.
  foreign key (activity_id, user_id) references public.activity_members (activity_id, user_id) on delete cascade
);

alter table public.trip_locations enable row level security;
revoke all on public.trip_locations from public, anon, authenticated;

-- On this trip in person (an approved member assigned to it). The admin of the app
-- is not let in by being admin: a person's location is for the people on the trip.
create or replace function public.is_on_trip(p_trip uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_approved_member()
     and exists (select 1 from public.activity_members am
                 join public.activities a on a.id = am.activity_id and a.type = 'trip'
                 where am.activity_id = p_trip and am.user_id = auth.uid());
$$;

-- The trip is over a day after its last day (or its first, when it has no end).
create or replace function public.trip_sharing_open(p_trip uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select coalesce(a.ends_on, a.starts_on) + 1 >= (now() at time zone 'utc')::date
                   from public.activities a where a.id = p_trip), true);
$$;

create or replace function public.trip_share_location(p_trip uuid, p_lat double precision, p_lng double precision, p_accuracy double precision default null)
returns timestamptz
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := now();
begin
  if not public.is_on_trip(p_trip) then
    raise exception 'Only people on this trip can share their location here' using errcode = '42501';
  end if;
  if not public.trip_sharing_open(p_trip) then
    raise exception 'This trip has ended, so sharing is off' using errcode = '22023';
  end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Not a place on the map' using errcode = '22023';
  end if;
  insert into public.trip_locations (activity_id, user_id, lat, lng, accuracy_m, updated_at)
  values (p_trip, auth.uid(), p_lat, p_lng, least(greatest(round(p_accuracy), 0), 100000)::integer, v_at)
  on conflict (activity_id, user_id) do update
    set lat = excluded.lat, lng = excluded.lng, accuracy_m = excluded.accuracy_m, updated_at = excluded.updated_at;
  -- No history: spots nobody refreshed in a day go.
  delete from public.trip_locations l where l.activity_id = p_trip and l.updated_at < v_at - interval '24 hours';
  return v_at;
end;
$$;

create or replace function public.trip_stop_sharing(p_trip uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.trip_locations l where l.activity_id = p_trip and l.user_id = auth.uid();
$$;

-- [{ user_id, name, me, role, lat, lng, accuracy_m, updated_at }], one per person on the trip.
-- lat/lng/accuracy_m/updated_at are null for someone who isn't sharing. No emails.
create or replace function public.trip_people(p_trip uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_on_trip(p_trip) then
    raise exception 'Only people on this trip can see where everyone is' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'user_id', am.user_id,
        'name', coalesce(nullif(btrim(m.full_name), ''), split_part(m.email, '@', 1)),
        'me', am.user_id = auth.uid(),
        'role', am.role,
        'lat', l.lat, 'lng', l.lng, 'accuracy_m', l.accuracy_m, 'updated_at', l.updated_at)
      order by am.user_id <> auth.uid(), l.updated_at desc nulls last, m.full_name)
    from public.activity_members am
    join public.members m on m.user_id = am.user_id and m.status = 'approved'
    left join public.trip_locations l
      on l.activity_id = am.activity_id and l.user_id = am.user_id
     and l.updated_at >= now() - interval '24 hours'
     and public.trip_sharing_open(p_trip)
    where am.activity_id = p_trip), '[]'::jsonb);
end;
$$;

revoke execute on function public.is_on_trip(uuid), public.trip_sharing_open(uuid),
       public.trip_share_location(uuid, double precision, double precision, double precision),
       public.trip_stop_sharing(uuid), public.trip_people(uuid)
  from public, anon;
grant execute on function public.is_on_trip(uuid),
      public.trip_share_location(uuid, double precision, double precision, double precision),
      public.trip_stop_sharing(uuid), public.trip_people(uuid)
  to authenticated;
