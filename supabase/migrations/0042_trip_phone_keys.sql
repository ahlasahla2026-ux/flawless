-- flawless: a personal "phone key" for sharing into a trip from an iPhone Shortcut.
--
-- iPhone doesn't let a web app appear in its Share menu, so a planner builds a small
-- Shortcut ("Send to flawless") once. The Shortcut posts what's shared to the edge
-- function trip-mail with this key: .../functions/v1/trip-mail?phone=<key>.
--
--   * one key per person per trip, made by that person, only if they plan the trip;
--   * kept only as a SHA-256 hash; the key itself is shown once, when it's made;
--   * a new key replaces the old one; the person can also turn it off;
--   * it stops working by itself when that person is no longer an approved planner on
--     the trip (or the admin): trip_phone_lookup checks that on every use;
--   * the trip's email key (trip_inbox, 0025) and the Gmail script are not touched.
--
-- Safe to run again.

create table if not exists public.trip_phone_keys (
  activity_id uuid not null references public.activities (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used timestamptz,
  primary key (activity_id, user_id)
);

alter table public.trip_phone_keys enable row level security;
-- No policies: read and written only through the functions below.
revoke all on public.trip_phone_keys from public, anon, authenticated;

-- Makes (or replaces) the signed-in planner's key for this trip, and returns it once.
create or replace function public.trip_phone_new_key(p_activity uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_key text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  if auth.uid() is null or not public.can_plan_trip(p_activity) then
    raise exception 'Only a planner on this trip can set up sharing from a phone';
  end if;
  if not exists (select 1 from public.activities where id = p_activity and type = 'trip') then
    raise exception 'No such trip';
  end if;
  insert into public.trip_phone_keys (activity_id, user_id, key_hash, created_at, last_used)
  values (p_activity, auth.uid(), encode(sha256(convert_to(v_key, 'UTF8')), 'hex'), now(), null)
  on conflict (activity_id, user_id) do update
    set key_hash = excluded.key_hash, created_at = excluded.created_at, last_used = null;
  return v_key;
end;
$$;

-- Whether the signed-in person has a key for this trip (never the key itself).
create or replace function public.trip_phone_status(p_activity uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'has_key', k.activity_id is not null,
    'key_made', k.created_at,
    'last_used', k.last_used)
  from (select 1) one
  left join public.trip_phone_keys k on k.activity_id = p_activity and k.user_id = auth.uid();
$$;

create or replace function public.trip_phone_remove_key(p_activity uuid)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.trip_phone_keys where activity_id = p_activity and user_id = auth.uid()
  returning true;
$$;

-- For the edge function only (service role): the trip and its plan for a key, if
-- the key's owner is still an approved planner on it (or the admin). Null otherwise.
create or replace function public.trip_phone_lookup(p_key text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.trip_phone_keys%rowtype;
  v_email text;
  v_out jsonb;
begin
  if p_key is null or char_length(p_key) not between 32 and 128 then
    return null;
  end if;
  select * into v_row from public.trip_phone_keys
  where key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
  if not found then
    return null;
  end if;
  select lower(u.email) into v_email from auth.users u where u.id = v_row.user_id;
  if v_email is null or not (
       exists (select 1 from public.flawless_admins ad where lower(ad.email) = v_email)
       or exists (select 1 from public.activity_members am
                  join public.members m on m.user_id = am.user_id and m.status = 'approved'
                  where am.activity_id = v_row.activity_id and am.user_id = v_row.user_id
                    and am.role = 'planner')) then
    return null;
  end if;
  select jsonb_build_object(
      'id', a.id, 'name', a.name, 'starts_on', a.starts_on, 'ends_on', a.ends_on,
      'sender', v_email,
      'items', coalesce((select jsonb_agg(jsonb_build_object(
          'id', p.id, 'day', p.day, 'at', p.at, 'title', p.title, 'place', p.place) order by p.day, p.at)
        from public.trip_plan p where p.activity_id = a.id), '[]'::jsonb))
    into v_out
  from public.activities a
  where a.id = v_row.activity_id and a.type = 'trip';
  if v_out is not null then
    update public.trip_phone_keys set last_used = now()
    where activity_id = v_row.activity_id and user_id = v_row.user_id;
  end if;
  return v_out;
end;
$$;

revoke execute on function public.trip_phone_new_key(uuid), public.trip_phone_status(uuid),
  public.trip_phone_remove_key(uuid), public.trip_phone_lookup(text) from public, anon;
grant execute on function public.trip_phone_new_key(uuid), public.trip_phone_status(uuid),
  public.trip_phone_remove_key(uuid) to authenticated;
revoke execute on function public.trip_phone_lookup(text) from authenticated;
grant execute on function public.trip_phone_lookup(text) to service_role;
