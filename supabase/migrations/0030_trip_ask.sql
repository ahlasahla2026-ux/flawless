-- flawless 0030: "Ask about the trip" (run after 0029).
--
-- A question box on the trip screen, for planners (0029). The edge function trip-ask checks that the
-- person is a planner on the trip, then sends Claude the trip's plan and the text of its
-- confirmations (emails and PDFs), and shows the answer.
--
-- What it adds (nothing that exists changes):
--   * public.trip_ask_usage: one row per question (trip, who, when, tokens used),
--     so each trip stays under a daily number of questions. The question and the
--     answer themselves are not kept. The admin can read it.
--   * public.trip_file_text: the text read out of a trip file (an emailed .txt or
--     a PDF), kept so a PDF is read once, not on every question. It goes when
--     the file's row is deleted. Nobody reads it from the app; only trip-ask
--     does, through the functions below.
--   * four functions for the service role only (the edge function):
--       trip_ask_context(trip)         the trip, its plan, its files, saved texts
--       trip_ask_claim(trip, user, n)  counts a question, or null when the trip
--                                      already asked n in the last 24 hours
--       trip_ask_done(row, in, out, model, ok)  tokens used; a failed call (ok
--                                      false) doesn't count against the limit
--       trip_file_text_save(file, text)
--
-- Safe to run again.

create table if not exists public.trip_ask_usage (
  id          bigint generated always as identity primary key,
  activity_id uuid not null references public.activities (id) on delete cascade,
  user_id     uuid references auth.users (id) on delete set null,
  asked_at    timestamptz not null default now(),
  in_tokens   integer not null default 0 check (in_tokens >= 0),
  out_tokens  integer not null default 0 check (out_tokens >= 0),
  model       text check (char_length(model) <= 60),
  ok          boolean            -- null while the answer is on its way
);

create index if not exists trip_ask_usage_trip_at on public.trip_ask_usage (activity_id, asked_at);

alter table public.trip_ask_usage enable row level security;
revoke all on public.trip_ask_usage from anon, authenticated;
grant select on public.trip_ask_usage to authenticated;

drop policy if exists trip_ask_usage_admin_read on public.trip_ask_usage;
create policy trip_ask_usage_admin_read on public.trip_ask_usage
  for select to authenticated
  using (public.is_admin());

-- The edge function counts today's questions for the chat's "questions left" line.
grant select on public.trip_ask_usage to service_role;

create table if not exists public.trip_file_text (
  file_id    uuid primary key references public.trip_files (id) on delete cascade,
  text       text not null check (char_length(text) <= 20000),
  created_at timestamptz not null default now()
);

alter table public.trip_file_text enable row level security;
revoke all on public.trip_file_text from anon, authenticated;

-- ---------------------------------------------------------------------------

create or replace function public.trip_ask_context(p_trip uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'trip', jsonb_build_object(
      'name', a.name, 'starts_on', a.starts_on, 'ends_on', a.ends_on,
      'destination', d.destination, 'notes', d.notes, 'languages', to_jsonb(d.languages)),
    'plan', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'day', p.day, 'at', to_char(p.at, 'HH24:MI'), 'title', p.title,
        'place', p.place, 'notes', p.notes) order by p.day nulls last, p.at nulls first, p.created_at)
      from public.trip_plan p where p.activity_id = a.id), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object(
        'id', f.id, 'plan_id', f.plan_id, 'path', f.path, 'name', f.name, 'mime', f.mime,
        'label', f.label, 'show_as', f.show_as, 'source', f.source,
        'mail', case when m.id is null then null else jsonb_build_object(
          'subject', m.subject, 'kind', m.kind, 'dates', to_jsonb(m.dates), 'note', m.note) end,
        'text', t.text, 'has_text', t.file_id is not null) order by f.created_at)
      from public.trip_files f
      left join public.trip_mail m on m.id = f.mail_id
      left join public.trip_file_text t on t.file_id = f.id
      where f.activity_id = a.id), '[]'::jsonb))
  from public.activities a
  left join public.trip_details d on d.activity_id = a.id
  where a.id = p_trip and a.type = 'trip';
$$;

create or replace function public.trip_ask_claim(p_trip uuid, p_user uuid, p_limit integer)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  -- One question at a time per trip while counting, so the limit holds exactly.
  perform pg_advisory_xact_lock(hashtext('trip-ask:' || p_trip::text));
  if (select count(*) from public.trip_ask_usage
      where activity_id = p_trip and asked_at > now() - interval '24 hours'
        and ok is not false) >= p_limit then
    return null;
  end if;
  insert into public.trip_ask_usage (activity_id, user_id) values (p_trip, p_user)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.trip_ask_done(p_id bigint, p_in integer, p_out integer, p_model text, p_ok boolean)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_trip uuid;
begin
  update public.trip_ask_usage
     set in_tokens = greatest(coalesce(p_in, 0), 0), out_tokens = greatest(coalesce(p_out, 0), 0),
         model = left(p_model, 60), ok = p_ok
   where id = p_id
  returning activity_id into v_trip;
  -- Questions this trip has used in the last 24 hours.
  return (select count(*)::integer from public.trip_ask_usage
          where activity_id = v_trip and asked_at > now() - interval '24 hours' and ok is not false);
end;
$$;

create or replace function public.trip_file_text_save(p_file uuid, p_text text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.trip_file_text (file_id, text)
  select f.id, left(coalesce(p_text, ''), 20000) from public.trip_files f where f.id = p_file
  on conflict (file_id) do update set text = excluded.text, created_at = now();
$$;

revoke execute on function public.trip_ask_context(uuid), public.trip_ask_claim(uuid, uuid, integer),
  public.trip_ask_done(bigint, integer, integer, text, boolean), public.trip_file_text_save(uuid, text)
  from public, anon, authenticated;
grant execute on function public.trip_ask_context(uuid), public.trip_ask_claim(uuid, uuid, integer),
  public.trip_ask_done(bigint, integer, integer, text, boolean), public.trip_file_text_save(uuid, text)
  to service_role;
