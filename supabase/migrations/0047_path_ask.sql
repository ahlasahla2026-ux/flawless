-- flawless 0047: a chat and "+ materials" on a learning path, like the trip's (run after 0046).
--
-- On a learning path's page (learn.js) there is now a chat box at the bottom: "Ask about the
-- material" (path-ask.js, edge function path-ask), and a + beside it that adds photos, camera
-- shots or PDFs to the path: textbook pages, a summary, a worksheet. The materials show in a
-- "Materials" list on the path's page, and the chat answers from them and from the path's own
-- topics and study notes.
--
-- What it adds (nothing that exists changes, no one's progress is touched):
--   * a private Storage bucket "path-files". A file lives at "<path id>/<file id>.<ext>".
--     Only the people on that path (students, parents) and the admin can see it or add there.
--     PDFs, pictures and plain text, up to 15 MB each. Nobody gets a public link.
--   * public.path_files: one row per material on a learning path.
--   * public.path_file_text: the words read out of a material (a PDF's text, or a photo's text
--     as Claude copied it out), kept so each file is read once, not on every question. Nobody
--     reads it from the app; only path-ask does, through the functions below.
--   * public.path_ask_usage: one row per question (path, who, when, tokens used), so each path
--     stays under a daily number of questions. The question and the answer aren't kept. The
--     admin can read it.
--   * public.path_ask_allowed(path): is the signed-in person on this learning path (or the
--     admin)? The edge function asks it as that person.
--   * four functions for the service role only (the edge function):
--       path_ask_context(path, user)    the path, its topics and notes, the test date, this
--                                       person's progress per topic, its materials and texts
--       path_ask_claim(path, user, n)   counts a question, or null when the path already asked n
--                                       in the last 24 hours
--       path_ask_done(row, in, out, model, ok)   tokens used; a failed call doesn't count
--       path_file_text_save(file, text)
--
-- Who may do what: everyone on the path reads its materials and adds them; a material is deleted
-- by whoever added it, or by the admin.
--
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- Storage bucket
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('path-files', 'path-files', false, 15728640,
        array['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif',
              'image/heic', 'image/heif', 'text/plain'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- public.trip_file_activity(name) (0025) reads the uuid in the first folder of a stored file's
-- name; it says nothing about trips, so the paths' bucket uses it too.

drop policy if exists "path-files: path reads" on storage.objects;
create policy "path-files: path reads" on storage.objects
  for select to authenticated
  using (bucket_id = 'path-files'
         and public.trip_file_activity(name) is not null
         and public.can_open_activity(public.trip_file_activity(name)));

drop policy if exists "path-files: path adds" on storage.objects;
create policy "path-files: path adds" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'path-files'
              and public.trip_file_activity(name) is not null
              and public.can_open_activity(public.trip_file_activity(name)));

drop policy if exists "path-files: owner or admin deletes" on storage.objects;
create policy "path-files: owner or admin deletes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'path-files'
         and public.trip_file_activity(name) is not null
         and public.can_open_activity(public.trip_file_activity(name))
         and (owner_id = auth.uid()::text or public.is_admin()));

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.path_files (
  id          uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.activities (id) on delete cascade,
  path        text not null unique,
  name        text not null check (char_length(name) between 1 and 200),
  mime        text not null check (char_length(mime) <= 100),
  size        integer not null check (size between 0 and 15728640),
  added_by    uuid default auth.uid() references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint path_files_path_in_path check (path like activity_id::text || '/%')
);
create index if not exists path_files_activity_idx on public.path_files (activity_id, created_at);

-- A material can only be added to a learning path, and can't move to another one.
create or replace function public.path_files_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from public.activities a where a.id = new.activity_id and a.type = 'learning_path') then
    raise exception 'Materials can only be added to a learning path';
  end if;
  if tg_op = 'UPDATE' and (new.activity_id <> old.activity_id) then
    raise exception 'A material can''t move to another path';
  end if;
  return new;
end;
$$;

drop trigger if exists path_files_check on public.path_files;
create trigger path_files_check
  before insert or update on public.path_files
  for each row execute function public.path_files_check();

alter table public.path_files enable row level security;
revoke all on public.path_files from anon, authenticated;
grant select, insert, delete on public.path_files to authenticated;

drop policy if exists path_files_read on public.path_files;
create policy path_files_read on public.path_files
  for select to authenticated
  using (public.can_open_activity(activity_id));

drop policy if exists path_files_add on public.path_files;
create policy path_files_add on public.path_files
  for insert to authenticated
  with check (public.can_open_activity(activity_id) and added_by = auth.uid());

drop policy if exists path_files_delete on public.path_files;
create policy path_files_delete on public.path_files
  for delete to authenticated
  using (public.can_open_activity(activity_id) and (added_by = auth.uid() or public.is_admin()));

create table if not exists public.path_file_text (
  file_id    uuid primary key references public.path_files (id) on delete cascade,
  text       text not null check (char_length(text) <= 20000),
  created_at timestamptz not null default now()
);

alter table public.path_file_text enable row level security;
revoke all on public.path_file_text from anon, authenticated;

create table if not exists public.path_ask_usage (
  id          bigint generated always as identity primary key,
  activity_id uuid not null references public.activities (id) on delete cascade,
  user_id     uuid references auth.users (id) on delete set null,
  asked_at    timestamptz not null default now(),
  in_tokens   integer not null default 0 check (in_tokens >= 0),
  out_tokens  integer not null default 0 check (out_tokens >= 0),
  model       text check (char_length(model) <= 60),
  ok          boolean            -- null while the answer is on its way
);

create index if not exists path_ask_usage_path_at on public.path_ask_usage (activity_id, asked_at);

alter table public.path_ask_usage enable row level security;
revoke all on public.path_ask_usage from anon, authenticated;
grant select on public.path_ask_usage to authenticated;

drop policy if exists path_ask_usage_admin_read on public.path_ask_usage;
create policy path_ask_usage_admin_read on public.path_ask_usage
  for select to authenticated
  using (public.is_admin());

grant select on public.path_ask_usage to service_role;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- Is the signed-in person on this learning path (any role), or the admin?
create or replace function public.path_ask_allowed(p_path uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.activities a where a.id = p_path and a.type = 'learning_path')
     and public.can_open_activity(p_path);
$$;

revoke execute on function public.path_ask_allowed(uuid) from public, anon;
grant execute on function public.path_ask_allowed(uuid) to authenticated;

-- What the chat knows about one path. p_user's own progress per topic is included (a parent or
-- the admin has none, so every topic reads not_started for them). The bank's questions and
-- their right answers are not included.
create or replace function public.path_ask_context(p_path uuid, p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'path', jsonb_build_object(
      'name', a.name, 'subject', d.subject,
      'bank_title', (select b.title from learn.banks b where b.id = d.bank)),
    'test', (select jsonb_build_object(
        'date', t.test_date,
        'plan', coalesce((select jsonb_agg(x order by x ->> 'day')
                          from jsonb_array_elements(t.plan) x
                          where (x ->> 'day') >= to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM-DD')),
                         '[]'::jsonb))
      from learn.tests t where t.path_id = a.id),
    'lessons', coalesce((select jsonb_agg(jsonb_build_object(
        'name', l.name, 'when', l.when_label,
        'topics', coalesce((select jsonb_agg(jsonb_build_object(
            'id', s.id, 'name', s.name, 'short', s.short, 'notes', s.notes,
            'state', case when p.mastered_at is not null then 'mastered'
                          when p.started_at is not null then 'learning' else 'not_started' end)
            order by s.position)
          from learn.skills s
          left join learn.progress p on p.user_id = p_user and p.bank_id = s.bank_id and p.skill_id = s.id
          where s.bank_id = l.bank_id and s.lesson_id = l.id), '[]'::jsonb))
        order by l.position)
      from learn.lessons l where l.bank_id = d.bank), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object(
        'id', f.id, 'path', f.path, 'name', f.name, 'mime', f.mime, 'size', f.size,
        'text', t.text, 'has_text', t.file_id is not null) order by f.created_at)
      from public.path_files f
      left join public.path_file_text t on t.file_id = f.id
      where f.activity_id = a.id), '[]'::jsonb))
  from public.activities a
  join public.learning_path_details d on d.activity_id = a.id
  where a.id = p_path and a.type = 'learning_path';
$$;

create or replace function public.path_ask_claim(p_path uuid, p_user uuid, p_limit integer)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext('path-ask:' || p_path::text));
  if (select count(*) from public.path_ask_usage
      where activity_id = p_path and asked_at > now() - interval '24 hours'
        and ok is not false) >= p_limit then
    return null;
  end if;
  insert into public.path_ask_usage (activity_id, user_id) values (p_path, p_user)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.path_ask_done(p_id bigint, p_in integer, p_out integer, p_model text, p_ok boolean)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_path uuid;
begin
  update public.path_ask_usage
     set in_tokens = greatest(coalesce(p_in, 0), 0), out_tokens = greatest(coalesce(p_out, 0), 0),
         model = left(p_model, 60), ok = p_ok
   where id = p_id
  returning activity_id into v_path;
  return (select count(*)::integer from public.path_ask_usage
          where activity_id = v_path and asked_at > now() - interval '24 hours' and ok is not false);
end;
$$;

create or replace function public.path_file_text_save(p_file uuid, p_text text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.path_file_text (file_id, text)
  select f.id, left(coalesce(p_text, ''), 20000) from public.path_files f where f.id = p_file
  on conflict (file_id) do update set text = excluded.text, created_at = now();
$$;

revoke execute on function public.path_ask_context(uuid, uuid), public.path_ask_claim(uuid, uuid, integer),
  public.path_ask_done(bigint, integer, integer, text, boolean), public.path_file_text_save(uuid, text)
  from public, anon, authenticated;
grant execute on function public.path_ask_context(uuid, uuid), public.path_ask_claim(uuid, uuid, integer),
  public.path_ask_done(bigint, integer, integer, text, boolean), public.path_file_text_save(uuid, text)
  to service_role;
