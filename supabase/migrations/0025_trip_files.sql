-- flawless 0025: files on trip items: booking confirmations, tickets and QR codes
-- (run after 0024).
--
-- What it adds (nothing that exists changes):
--   * a private Storage bucket "trip-files". A file lives at
--     "<trip id>/<file id>.<ext>". Only the people on that trip (and the admin)
--     can see it, and only they can add files there. Nobody gets a public link.
--     PDFs, pictures and plain text, up to 15 MB each.
--   * public.trip_files: one row per file, on one plan item (plan_id), or on no
--     item yet (plan_id null: "not placed yet", e.g. an email that couldn't be
--     matched). show_as 'pass' is a ticket or QR code to show at a gate (opens
--     full screen); 'doc' is a document to read.
--   * public.trip_mail: one row per confirmation email forwarded to the trip
--     (edge function trip-mail): who sent it, its subject, what kind of booking
--     it looked like, the booking number found, and which item it went to.
--   * public.trip_inbox: the secret key of each trip's email address, kept
--     only as a SHA-256 hash. The admin makes a key with trip_inbox_new_key();
--     it is shown once.
--
-- Who may do what:
--   * everyone on the trip reads its files and emails, adds files, and may move
--     a file to another item or change how it shows;
--   * a file is deleted by whoever added it, or by the admin (emailed files: the
--     admin);
--   * the edge function trip-mail writes emailed files through the
--     service-role-only functions at the end.
--
-- Deleting a plan item keeps its files, as "not placed yet". Deleting a whole
-- trip deletes its rows; the stored files then stay in the bucket until removed
-- in the Supabase dashboard.
--
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- Storage bucket
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('trip-files', 'trip-files', false, 15728640,
        array['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif',
              'image/heic', 'image/heif', 'text/plain'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- The trip a stored file belongs to: the first folder of its name, when that is a uuid.
create or replace function public.trip_file_activity(p_name text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then split_part(p_name, '/', 1)::uuid
  end;
$$;

drop policy if exists "trip-files: trip reads" on storage.objects;
create policy "trip-files: trip reads" on storage.objects
  for select to authenticated
  using (bucket_id = 'trip-files'
         and public.trip_file_activity(name) is not null
         and public.can_open_activity(public.trip_file_activity(name)));

drop policy if exists "trip-files: trip adds" on storage.objects;
create policy "trip-files: trip adds" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'trip-files'
              and public.trip_file_activity(name) is not null
              and public.can_open_activity(public.trip_file_activity(name)));

drop policy if exists "trip-files: owner or admin deletes" on storage.objects;
create policy "trip-files: owner or admin deletes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'trip-files'
         and public.trip_file_activity(name) is not null
         and public.can_open_activity(public.trip_file_activity(name))
         and (owner_id = auth.uid()::text or public.is_admin()));

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.trip_mail (
  id          uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.activities (id) on delete cascade,
  plan_id     uuid references public.trip_plan (id) on delete set null,
  received_at timestamptz not null default now(),
  sender      text check (char_length(sender) <= 320),
  subject     text check (char_length(subject) <= 300),
  kind        text not null default 'other' check (kind in ('flight', 'hotel', 'train', 'cruise', 'car', 'ticket', 'other')),
  booking_ref text check (char_length(booking_ref) <= 40),
  dates       date[] not null default '{}',
  matched     boolean not null default false,
  note        text check (char_length(note) <= 300)
);
create index if not exists trip_mail_activity_idx on public.trip_mail (activity_id, received_at desc);

create table if not exists public.trip_files (
  id          uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.activities (id) on delete cascade,
  plan_id     uuid references public.trip_plan (id) on delete set null,
  mail_id     uuid references public.trip_mail (id) on delete set null,
  path        text not null unique,
  name        text not null check (char_length(name) between 1 and 200),
  mime        text not null check (char_length(mime) <= 100),
  size        integer not null check (size between 0 and 15728640),
  show_as     text not null default 'doc' check (show_as in ('pass', 'doc')),
  label       text check (char_length(label) <= 80),
  source      text not null default 'upload' check (source in ('upload', 'email')),
  added_by    uuid default auth.uid() references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint trip_files_path_in_trip check (path like activity_id::text || '/%')
);
create index if not exists trip_files_activity_idx on public.trip_files (activity_id, plan_id, created_at);

create table if not exists public.trip_inbox (
  activity_id uuid primary key references public.activities (id) on delete cascade,
  key_hash    text not null unique,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid() references auth.users (id) on delete set null
);

-- A file or an email can only sit on an item of its own trip, and only on a trip.
create or replace function public.trip_files_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from public.activities a where a.id = new.activity_id and a.type = 'trip') then
    raise exception 'Files can only be added to a trip';
  end if;
  if new.plan_id is not null and not exists (
       select 1 from public.trip_plan p where p.id = new.plan_id and p.activity_id = new.activity_id) then
    raise exception 'That plan item is on another trip';
  end if;
  if tg_op = 'UPDATE' and (new.activity_id <> old.activity_id) then
    raise exception 'A file can''t move to another trip';
  end if;
  return new;
end;
$$;

drop trigger if exists trip_files_check on public.trip_files;
create trigger trip_files_check
  before insert or update on public.trip_files
  for each row execute function public.trip_files_check();

drop trigger if exists trip_mail_check on public.trip_mail;
create trigger trip_mail_check
  before insert or update on public.trip_mail
  for each row execute function public.trip_files_check();

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.trip_files enable row level security;
alter table public.trip_mail  enable row level security;
alter table public.trip_inbox enable row level security; -- no policies: only the functions below

drop policy if exists "trip_files: trip reads" on public.trip_files;
create policy "trip_files: trip reads" on public.trip_files
  for select to authenticated
  using (public.can_open_activity(activity_id));

drop policy if exists "trip_files: trip adds" on public.trip_files;
create policy "trip_files: trip adds" on public.trip_files
  for insert to authenticated
  with check (public.can_open_activity(activity_id)
              and added_by = auth.uid()
              and source = 'upload'
              and mail_id is null);

drop policy if exists "trip_files: trip moves" on public.trip_files;
create policy "trip_files: trip moves" on public.trip_files
  for update to authenticated
  using (public.can_open_activity(activity_id))
  with check (public.can_open_activity(activity_id));

drop policy if exists "trip_files: owner or admin deletes" on public.trip_files;
create policy "trip_files: owner or admin deletes" on public.trip_files
  for delete to authenticated
  using (public.can_open_activity(activity_id)
         and (added_by = auth.uid() or public.is_admin()));

drop policy if exists "trip_mail: trip reads" on public.trip_mail;
create policy "trip_mail: trip reads" on public.trip_mail
  for select to authenticated
  using (public.can_open_activity(activity_id));

drop policy if exists "trip_mail: admin deletes" on public.trip_mail;
create policy "trip_mail: admin deletes" on public.trip_mail
  for delete to authenticated
  using (public.is_admin());

revoke all on public.trip_files, public.trip_mail, public.trip_inbox from anon, authenticated;
grant select, insert, delete on public.trip_files to authenticated;
grant update (plan_id, show_as, label, name) on public.trip_files to authenticated;
grant select, delete on public.trip_mail to authenticated;

-- ---------------------------------------------------------------------------
-- The trip's email key (admin)
-- ---------------------------------------------------------------------------

-- A new secret key for the trip's email address. The old one stops working.
-- Returns the key; only its hash is kept.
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
  if not public.is_admin() then
    raise exception 'Only the admin can set up the trip''s email';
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

-- Whether the trip has an email key, since when, and how many emails came in.
create or replace function public.trip_inbox_status(p_activity uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.is_admin() then jsonb_build_object(
    'has_key', exists (select 1 from public.trip_inbox where activity_id = p_activity),
    'key_made', (select created_at from public.trip_inbox where activity_id = p_activity),
    'emails', (select count(*) from public.trip_mail where activity_id = p_activity),
    'last_email', (select max(received_at) from public.trip_mail where activity_id = p_activity))
  end;
$$;

-- Turn the trip's email address off.
create or replace function public.trip_inbox_remove_key(p_activity uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only the admin can change the trip''s email';
  end if;
  delete from public.trip_inbox where activity_id = p_activity;
end;
$$;

-- ---------------------------------------------------------------------------
-- For the edge function trip-mail (service role only)
-- ---------------------------------------------------------------------------

-- The trip behind a key, with its plan and whether the sender may add to it.
-- Returns null for an unknown key.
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
        where am.activity_id = t.id), false),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'day', p.day, 'at', p.at, 'title', p.title, 'place', p.place) order by p.day, p.at)
      from public.trip_plan p where p.activity_id = t.id), '[]'::jsonb))
  from t;
$$;

-- Keep one forwarded email and its files (already uploaded to the bucket).
-- p_mail: {sender, subject, kind, booking_ref, dates[], plan_id, matched, note}
-- p_files: [{path, name, mime, size, show_as}]
create or replace function public.trip_mail_save(p_activity uuid, p_mail jsonb, p_files jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_mail uuid;
  v_plan uuid := nullif(p_mail ->> 'plan_id', '')::uuid;
  f jsonb;
begin
  if v_plan is not null and not exists (
       select 1 from public.trip_plan where id = v_plan and activity_id = p_activity) then
    v_plan := null;
  end if;
  insert into public.trip_mail (activity_id, plan_id, sender, subject, kind, booking_ref, dates, matched, note)
  values (p_activity, v_plan,
          left(p_mail ->> 'sender', 320), left(p_mail ->> 'subject', 300),
          coalesce(nullif(p_mail ->> 'kind', ''), 'other'),
          left(nullif(p_mail ->> 'booking_ref', ''), 40),
          coalesce((select array_agg(x::date) from jsonb_array_elements_text(p_mail -> 'dates') x), '{}'),
          v_plan is not null,
          left(p_mail ->> 'note', 300))
  returning id into v_mail;
  for f in select * from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) loop
    insert into public.trip_files (activity_id, plan_id, mail_id, path, name, mime, size, show_as, source, added_by)
    values (p_activity, v_plan, v_mail, f ->> 'path', left(f ->> 'name', 200), f ->> 'mime',
            (f ->> 'size')::int, coalesce(f ->> 'show_as', 'doc'), 'email', null);
  end loop;
  return v_mail;
end;
$$;

revoke execute on function public.trip_file_activity(text), public.trip_files_check(),
       public.trip_inbox_new_key(uuid), public.trip_inbox_status(uuid), public.trip_inbox_remove_key(uuid),
       public.trip_mail_lookup(text, text), public.trip_mail_save(uuid, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.trip_file_activity(text) to authenticated;
grant execute on function public.trip_inbox_new_key(uuid), public.trip_inbox_status(uuid),
      public.trip_inbox_remove_key(uuid) to authenticated;
grant execute on function public.trip_mail_lookup(text, text), public.trip_mail_save(uuid, jsonb, jsonb)
  to service_role;
