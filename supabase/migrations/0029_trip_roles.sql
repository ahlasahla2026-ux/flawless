-- flawless 0029: planners and travellers on a trip (run after 0028).
--
-- A trip had one role, "participant". Now it has two:
--   * traveller (the default for anyone put on a trip from now on): sees the trip, its map,
--     files and tickets, keeps it offline, and uses the Live translator. Read only.
--   * planner: everything a traveller can, and changes the trip: its name, dates and notes,
--     plan items and map pins, adding, moving and deleting files, the trip's email address,
--     "Read the emails again", and the "Ask about the trip" chat (0030).
-- Everyone already on a trip becomes a planner, so nobody loses anything today.
-- The admin can still do everything, and picks the role when putting someone on a trip.
--
-- What changes:
--   * activity_roles('trip') is now {traveller, planner}; participant rows become planner.
--   * new public.can_plan_trip(trip): the admin, or an approved planner on that trip.
--   * trip_plan, trip_details: planners may add, change and delete (before: admin only).
--   * new public.trip_update_basics(trip, name, starts, ends): a planner changes the trip's
--     name and dates (the activities row itself stays admin only).
--   * trip_files and the trip-files bucket: adding, moving and deleting files needs a
--     planner (before: anyone on the trip; deleting: whoever added it, or emailed files).
--     Reading stays open to everyone on the trip.
--   * trip_mail: a planner may delete an emailed confirmation (before: admin only).
--   * the trip's email address (trip_inbox_*), "Read the emails again"
--     (trip_mail_reread_data) and who may forward emails into the trip (trip_mail_lookup):
--     planners and the admin.
--
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- The roles
-- ---------------------------------------------------------------------------

create or replace function public.activity_roles(p_type text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_type
    when 'learning_path' then array['student', 'parent']
    when 'trip'          then array['traveller', 'planner']
    when 'tournament'    then array['follower']
    else array['member']
  end;
$$;

update public.activity_members am
set role = 'planner'
from public.activities a
where a.id = am.activity_id and a.type = 'trip' and am.role = 'participant';

create or replace function public.can_plan_trip(p_trip uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin()
      or (public.is_approved_member()
          and exists (select 1 from public.activity_members am
                      join public.activities a on a.id = am.activity_id and a.type = 'trip'
                      where am.activity_id = p_trip and am.user_id = auth.uid() and am.role = 'planner'));
$$;

revoke execute on function public.can_plan_trip(uuid) from public, anon;
grant execute on function public.can_plan_trip(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The plan and the trip's details
-- ---------------------------------------------------------------------------

drop policy if exists "trip_plan: planners add" on public.trip_plan;
create policy "trip_plan: planners add" on public.trip_plan
  for insert to authenticated
  with check (public.can_plan_trip(activity_id));

drop policy if exists "trip_plan: planners change" on public.trip_plan;
create policy "trip_plan: planners change" on public.trip_plan
  for update to authenticated
  using (public.can_plan_trip(activity_id))
  with check (public.can_plan_trip(activity_id));

drop policy if exists "trip_plan: planners delete" on public.trip_plan;
create policy "trip_plan: planners delete" on public.trip_plan
  for delete to authenticated
  using (public.can_plan_trip(activity_id));

drop policy if exists "trip_details: planners change" on public.trip_details;
create policy "trip_details: planners change" on public.trip_details
  for update to authenticated
  using (public.can_plan_trip(activity_id))
  with check (public.can_plan_trip(activity_id));

-- Name and dates live on the shared activities row, which stays admin only; this changes
-- just those three fields of a trip the person plans.
create or replace function public.trip_update_basics(p_trip uuid, p_name text, p_starts date, p_ends date)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.can_plan_trip(p_trip) then
    raise exception 'Only a planner on this trip can change it' using errcode = '42501';
  end if;
  if p_starts is not null and p_ends is not null and p_ends < p_starts then
    raise exception 'The trip ends before it starts' using errcode = '22023';
  end if;
  update public.activities
     set name = btrim(p_name), starts_on = p_starts, ends_on = p_ends
   where id = p_trip and type = 'trip';
end;
$$;

revoke execute on function public.trip_update_basics(uuid, text, date, date) from public, anon;
grant execute on function public.trip_update_basics(uuid, text, date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- Files
-- ---------------------------------------------------------------------------

drop policy if exists "trip_files: trip adds" on public.trip_files;
create policy "trip_files: trip adds" on public.trip_files
  for insert to authenticated
  with check (public.can_plan_trip(activity_id)
              and added_by = auth.uid()
              and source = 'upload'
              and mail_id is null);

drop policy if exists "trip_files: trip moves" on public.trip_files;
create policy "trip_files: trip moves" on public.trip_files
  for update to authenticated
  using (public.can_plan_trip(activity_id))
  with check (public.can_plan_trip(activity_id));

drop policy if exists "trip_files: owner or admin deletes" on public.trip_files;
drop policy if exists "trip_files: planners delete" on public.trip_files;
create policy "trip_files: planners delete" on public.trip_files
  for delete to authenticated
  using (public.can_plan_trip(activity_id));

drop policy if exists "trip_mail: admin deletes" on public.trip_mail;
drop policy if exists "trip_mail: planners delete" on public.trip_mail;
create policy "trip_mail: planners delete" on public.trip_mail
  for delete to authenticated
  using (public.can_plan_trip(activity_id));

drop policy if exists "trip-files: trip adds" on storage.objects;
create policy "trip-files: trip adds" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'trip-files'
              and public.trip_file_activity(name) is not null
              and public.can_plan_trip(public.trip_file_activity(name)));

drop policy if exists "trip-files: owner or admin deletes" on storage.objects;
drop policy if exists "trip-files: planners delete" on storage.objects;
create policy "trip-files: planners delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'trip-files'
         and public.trip_file_activity(name) is not null
         and public.can_plan_trip(public.trip_file_activity(name)));

-- ---------------------------------------------------------------------------
-- The trip's email address and forwarded emails
-- ---------------------------------------------------------------------------

create or replace function public.trip_inbox_new_key(p_activity uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_key text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  if not public.can_plan_trip(p_activity) then
    raise exception 'Only a planner on this trip can set up its email';
  end if;
  if not exists (select 1 from public.activities where id = p_activity and type = 'trip') then
    raise exception 'No such trip';
  end if;
  insert into public.trip_inbox (activity_id, key_hash, created_at, created_by)
  values (p_activity, encode(sha256(convert_to(v_key, 'UTF8')), 'hex'), now(), auth.uid())
  on conflict (activity_id) do update
    set key_hash = excluded.key_hash, created_at = excluded.created_at, created_by = excluded.created_by;
  return v_key;
end;
$$;

create or replace function public.trip_inbox_status(p_activity uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.can_plan_trip(p_activity) then jsonb_build_object(
    'has_key', exists (select 1 from public.trip_inbox where activity_id = p_activity),
    'key_made', (select created_at from public.trip_inbox where activity_id = p_activity),
    'emails', (select count(*) from public.trip_mail where activity_id = p_activity),
    'last_email', (select max(received_at) from public.trip_mail where activity_id = p_activity))
  end;
$$;

create or replace function public.trip_inbox_remove_key(p_activity uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_plan_trip(p_activity) then
    raise exception 'Only a planner on this trip can change its email';
  end if;
  delete from public.trip_inbox where activity_id = p_activity;
end;
$$;

-- Same as 0025, but only the admin and the trip's planners may forward emails into it.
create or replace function public.trip_mail_lookup(p_key text, p_sender text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with t as (
    select a.id, a.name, a.starts_on, a.ends_on, d.destination
    from public.trip_inbox i
    join public.activities a on a.id = i.activity_id and a.type = 'trip'
    left join public.trip_details d on d.activity_id = a.id
    where p_key is not null and char_length(p_key) between 32 and 128
      and i.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')
  )
  select jsonb_build_object(
    'id', t.id, 'name', t.name, 'starts_on', t.starts_on, 'ends_on', t.ends_on,
    'destination', t.destination,
    'sender_ok', coalesce(lower(p_sender) in (
        select lower(ad.email) from public.flawless_admins ad
        union
        select lower(u.email) from public.activity_members am
        join auth.users u on u.id = am.user_id
        join public.members m on m.user_id = am.user_id and m.status = 'approved'
        where am.activity_id = t.id and am.role = 'planner'), false),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'day', p.day, 'at', p.at, 'title', p.title, 'place', p.place) order by p.day, p.at)
      from public.trip_plan p where p.activity_id = t.id), '[]'::jsonb))
  from t;
$$;

-- Same as 0027, but for planners: reading again moves the email's files.
create or replace function public.trip_mail_reread_data(p_mail uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'mail_id', m.id, 'activity_id', m.activity_id, 'subject', m.subject, 'plan_id', m.plan_id,
    'trip', jsonb_build_object('starts_on', a.starts_on, 'ends_on', a.ends_on),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'day', p.day, 'at', p.at, 'title', p.title, 'place', p.place) order by p.day, p.at)
      from public.trip_plan p where p.activity_id = m.activity_id), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object('path', f.path, 'mime', f.mime) order by f.created_at)
      from public.trip_files f where f.mail_id = m.id), '[]'::jsonb))
  from public.trip_mail m
  join public.activities a on a.id = m.activity_id
  where m.id = p_mail and public.can_plan_trip(m.activity_id);
$$;
