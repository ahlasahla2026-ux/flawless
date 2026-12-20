-- flawless 0023: where each trip plan item is, for the trip's map (run after 0022).
--
-- Adds a spot to public.trip_plan:
--   * lat, lng   the place's coordinates (both or neither);
--   * geo_label  what the spot is, as the map search named it, or "Pinned on the map"
--                when the admin put the pin by hand.
--
-- The page looks a place up once, when the admin saves it (OpenStreetMap's
-- Nominatim, free, one request a second), and keeps the answer here, so nobody
-- looks it up again. When an item's place text changes, its old spot no longer
-- fits: trip_plan_clear_spot() takes it off in the same update, unless that
-- update also sets a new spot.
--
-- Who may change it is what 0009 already says for trip_plan: the admin changes,
-- everyone on the trip reads. No new access rules.
--
-- Additive (new columns, all empty) and safe to run again.

alter table public.trip_plan
  add column if not exists lat       double precision,
  add column if not exists lng       double precision,
  add column if not exists geo_label text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'trip_plan_spot_ok') then
    alter table public.trip_plan add constraint trip_plan_spot_ok check (
      (lat is null) = (lng is null)
      and (lat is null or (lat between -90 and 90 and lng between -180 and 180))
      and (geo_label is null or char_length(geo_label) <= 300));
  end if;
end $$;

-- A changed place loses its old spot (unless the same update sets a new one).
create or replace function public.trip_plan_clear_spot()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.place is distinct from old.place
     and new.lat is not distinct from old.lat
     and new.lng is not distinct from old.lng then
    new.lat := null;
    new.lng := null;
    new.geo_label := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trip_plan_clear_spot on public.trip_plan;
create trigger trip_plan_clear_spot
  before update of place on public.trip_plan
  for each row execute function public.trip_plan_clear_spot();

revoke execute on function public.trip_plan_clear_spot() from public, anon, authenticated;
