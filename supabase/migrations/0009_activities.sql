-- flawless: everything is an activity.
--
-- Run this once in Supabase: SQL Editor > New query > paste this whole file > Run.
-- Run it together with the app version that has activities (the old screens
-- read the trips and learning_paths tables, which this replaces).
-- Safe to run again.
--
-- Before: trips and learning paths were two separate kinds of thing, each with
-- its own tables and its own "who is on it" table.
-- After: one table, public.activities, holds every activity with a type:
--   * 'trip'           a family trip: dates, where to, and a day-by-day plan
--   * 'learning_path'  a learning path: a subject and, optionally, an exercise
--                      bank to practise (the 9th-grade Math path)
-- Everything activities share lives in public.activities (type, name, dates)
-- and public.activity_members (who is on it). What only one type has lives in
-- that type's own table, one row per activity:
--   * public.trip_details, public.trip_plan
--   * public.learning_path_details
-- A new kind of activity later is one more type and one more details table.
--
-- Existing trips and learning paths keep their ids, so the Math path's
-- question bank, lessons and test plan (schema learn) stay attached to it.

-- ---------------------------------------------------------------------------
-- Shared base
-- ---------------------------------------------------------------------------

create table if not exists public.activities (
  id         uuid primary key default gen_random_uuid(),
  type       text not null check (type in ('trip', 'learning_path')),
  name       text not null check (char_length(name) between 1 and 120),
  starts_on  date,
  ends_on    date,
  created_at timestamptz not null default now(),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);

create index if not exists activities_type_idx on public.activities (type, starts_on);

create table if not exists public.activity_members (
  activity_id uuid not null references public.activities (id) on delete cascade,
  user_id     uuid not null references public.members (user_id) on delete cascade,
  assigned_at timestamptz not null default now(),
  primary key (activity_id, user_id)
);

create index if not exists activity_members_user_idx on public.activity_members (user_id);

-- Only approved members can be assigned (same rule as before).
drop trigger if exists activity_members_approved on public.activity_members;
create trigger activity_members_approved
  before insert or update on public.activity_members
  for each row execute function public.assignee_is_approved();

-- ---------------------------------------------------------------------------
-- Trip: where to, and a day-by-day plan
-- ---------------------------------------------------------------------------

create table if not exists public.trip_details (
  activity_id uuid primary key references public.activities (id) on delete cascade,
  destination text check (char_length(destination) <= 120),
  notes       text check (char_length(notes) <= 2000)
);

-- One thing to do on the trip. day is null for an idea with no day yet.
create table if not exists public.trip_plan (
  id          uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.trip_details (activity_id) on delete cascade,
  day         date,
  at          time,
  title       text not null check (char_length(title) between 1 and 120),
  place       text check (char_length(place) <= 200),
  notes       text check (char_length(notes) <= 1000),
  created_at  timestamptz not null default now()
);

create index if not exists trip_plan_activity_idx on public.trip_plan (activity_id, day, at);

-- ---------------------------------------------------------------------------
-- Learning path: a subject and, optionally, an exercise bank
-- ---------------------------------------------------------------------------

create table if not exists public.learning_path_details (
  activity_id uuid primary key references public.activities (id) on delete cascade,
  subject     text not null check (char_length(subject) between 1 and 80),
  bank        text references learn.banks (id)
);

-- A details row must belong to an activity of its own type.
create or replace function public.details_match_type()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  want text := tg_argv[0];
  got text;
begin
  select type into got from public.activities where id = new.activity_id;
  if got is distinct from want then
    raise exception 'this activity is not a %', replace(want, '_', ' ');
  end if;
  return new;
end;
$$;

drop trigger if exists trip_details_type on public.trip_details;
create trigger trip_details_type
  before insert or update on public.trip_details
  for each row execute function public.details_match_type('trip');

drop trigger if exists learning_path_details_type on public.learning_path_details;
create trigger learning_path_details_type
  before insert or update on public.learning_path_details
  for each row execute function public.details_match_type('learning_path');

-- An activity's type can't change once it has details of another type.
create or replace function public.activity_type_fixed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.type is distinct from old.type then
    raise exception 'an activity''s type can''t be changed';
  end if;
  return new;
end;
$$;

drop trigger if exists activities_type_fixed on public.activities;
create trigger activities_type_fixed
  before update on public.activities
  for each row execute function public.activity_type_fixed();

-- ---------------------------------------------------------------------------
-- Move what exists (only when the old tables are still there)
-- ---------------------------------------------------------------------------

do $$
begin
  if to_regclass('public.trips') is not null then
    insert into public.activities (id, type, name, starts_on, ends_on, created_at)
    select id, 'trip', name, starts_on, ends_on, created_at from public.trips
    on conflict (id) do nothing;
    insert into public.trip_details (activity_id)
    select id from public.trips
    on conflict (activity_id) do nothing;
    insert into public.activity_members (activity_id, user_id, assigned_at)
    select trip_id, user_id, assigned_at from public.trip_members
    on conflict do nothing;
  end if;

  if to_regclass('public.learning_paths') is not null then
    insert into public.activities (id, type, name, created_at)
    select id, 'learning_path',
           case when title is null or title = '' then subject else subject || ': ' || title end,
           created_at
    from public.learning_paths
    on conflict (id) do nothing;
    insert into public.learning_path_details (activity_id, subject, bank)
    select id, subject, bank from public.learning_paths
    on conflict (activity_id) do nothing;
    insert into public.activity_members (activity_id, user_id, assigned_at)
    select path_id, user_id, assigned_at from public.learning_path_members
    on conflict do nothing;
  end if;
end;
$$;

-- A learning path's test now points at the activity.
alter table learn.tests drop constraint if exists tests_path_id_fkey;
alter table learn.tests drop constraint if exists tests_activity_fkey;
alter table learn.tests
  add constraint tests_activity_fkey
  foreign key (path_id) references public.learning_path_details (activity_id) on delete cascade;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- True when the signed-in user may open this activity: an admin, or an
-- approved member who is on it.
create or replace function public.can_open_activity(p_activity uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin()
      or (public.is_approved_member()
          and exists (select 1 from public.activity_members am
                      where am.activity_id = p_activity and am.user_id = auth.uid()));
$$;

-- Make an activity and its type's details in one go. Admins only.
-- p_details: trip {destination, notes}; learning_path {subject}.
create or replace function public.create_activity(
  p_type text, p_name text, p_starts_on date default null, p_ends_on date default null,
  p_details jsonb default '{}'::jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  d jsonb := coalesce(p_details, '{}'::jsonb);
begin
  if not public.is_admin() then
    raise exception 'only an admin can do this' using errcode = '42501';
  end if;

  insert into public.activities (type, name, starts_on, ends_on)
  values (p_type, trim(p_name), p_starts_on, p_ends_on)
  returning id into v_id;

  if p_type = 'trip' then
    insert into public.trip_details (activity_id, destination, notes)
    values (v_id, nullif(trim(d ->> 'destination'), ''), nullif(trim(d ->> 'notes'), ''));
  elsif p_type = 'learning_path' then
    insert into public.learning_path_details (activity_id, subject)
    values (v_id, coalesce(nullif(trim(d ->> 'subject'), ''), trim(p_name)));
  end if;

  return v_id;
end;
$$;

-- The learning-path access check used by every practice and test function.
create or replace function learn.path_bank(p_path uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_bank text;
begin
  if auth.uid() is null then
    raise exception 'please sign in' using errcode = '42501';
  end if;
  select d.bank into v_bank
  from public.learning_path_details d
  where d.activity_id = p_path
    and public.can_open_activity(p_path);
  if v_bank is null then
    raise exception 'this learning path isn''t open to you' using errcode = '42501';
  end if;
  return v_bank;
end;
$$;

create or replace function public.learn_map(p_path uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_lessons jsonb;
  v_next jsonb;
begin
  with st as (
    select s.bank_id, s.id, s.lesson_id, s.position, s.name, s.short,
           case when p.mastered_at is not null then 'mastered'
                when p.started_at is not null then 'learning' else 'not_started' end as state
    from learn.skills s
    left join learn.progress p on p.user_id = v_uid and p.bank_id = s.bank_id and p.skill_id = s.id
    where s.bank_id = v_bank
  )
  select jsonb_agg(jsonb_build_object(
           'id', l.id, 'number', l.position + 1, 'name', l.name, 'when', l.when_label,
           'total', (select count(*) from st where st.lesson_id = l.id),
           'mastered', (select count(*) from st where st.lesson_id = l.id and st.state = 'mastered'),
           'skills', (select coalesce(jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'short', st.short,
                                                                    'state', st.state) order by st.position), '[]'::jsonb)
                      from st where st.lesson_id = l.id))
         order by l.position)
    into v_lessons
  from learn.lessons l where l.bank_id = v_bank;

  select jsonb_build_object('id', s.id, 'name', s.name) into v_next
  from learn.skills s
  left join learn.progress p on p.user_id = v_uid and p.bank_id = s.bank_id and p.skill_id = s.id
  left join lateral (select max(a.id) as last_id from learn.answers a
                     where a.user_id = v_uid and a.bank_id = s.bank_id and a.skill_id = s.id) la on true
  where s.bank_id = v_bank and p.mastered_at is null
  order by la.last_id desc nulls last, s.position
  limit 1;

  return jsonb_build_object(
    'path', (select jsonb_build_object('id', a.id, 'name', a.name, 'subject', d.subject)
             from public.activities a
             join public.learning_path_details d on d.activity_id = a.id
             where a.id = p_path),
    'lessons', coalesce(v_lessons, '[]'::jsonb),
    'crowns', (select count(*) from learn.progress p
               where p.user_id = v_uid and p.bank_id = v_bank and p.mastered_at is not null),
    'skills', (select count(*) from learn.skills s where s.bank_id = v_bank),
    'review_count', (select count(*) from learn.review r
                     join learn.questions q on q.bank_id = r.bank_id and q.key = r.question_key
                     where r.user_id = v_uid and r.bank_id = v_bank),
    'next', v_next);
end;
$$;

create or replace function learn.hand_in(p_id bigint, p_timed_out boolean)
returns learn.attempts
language plpgsql
security definer
set search_path = ''
as $$
declare
  a learn.attempts;
  v_bank text;
  v_total int;
  v_right int;
begin
  select * into a from learn.attempts where id = p_id for update;
  if a.submitted_at is not null then
    return a;
  end if;
  select d.bank into v_bank
  from learn.tests t join public.learning_path_details d on d.activity_id = t.path_id
  where t.id = a.test_id;
  v_total := jsonb_array_length(a.questions);
  select count(*) into v_right
  from jsonb_array_elements(a.questions) q
  where learn.is_right(v_bank, q->>'key', a.answers -> (q->>'key'));
  insert into learn.review (user_id, bank_id, question_key, skill_id)
  select a.user_id, v_bank, q->>'key', q->>'skill_id'
  from jsonb_array_elements(a.questions) q
  where not learn.is_right(v_bank, q->>'key', a.answers -> (q->>'key'))
  on conflict do nothing;
  update learn.attempts
  set submitted_at = case when p_timed_out then coalesce(due_at, now()) else now() end,
      timed_out = p_timed_out,
      grade = case when v_total > 0 then (200 * v_right + v_total) / (2 * v_total) else 0 end
  where id = p_id
  returning * into a;
  return a;
end;
$$;

create or replace function public.decide_join_request(p_user_id uuid, p_approve boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only an admin can do this' using errcode = '42501';
  end if;

  update public.members
     set status     = case when p_approve then 'approved' else 'declined' end,
         decided_at = now(),
         decided_by = auth.uid()
   where user_id = p_user_id;

  if not found then
    raise exception 'no such request';
  end if;

  -- A declined person loses any activities they were on.
  if not p_approve then
    delete from public.activity_members where user_id = p_user_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- The old tables go (their rows were copied above)
-- ---------------------------------------------------------------------------

drop table if exists public.trip_members, public.trips,
                     public.learning_path_members, public.learning_paths;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.activities            enable row level security;
alter table public.activity_members      enable row level security;
alter table public.trip_details          enable row level security;
alter table public.trip_plan             enable row level security;
alter table public.learning_path_details enable row level security;

-- Admins manage everything; an approved member reads the activities they're on.
drop policy if exists "activities: admin all" on public.activities;
create policy "activities: admin all" on public.activities
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "activities: members read own" on public.activities;
create policy "activities: members read own" on public.activities
  for select to authenticated
  using (public.can_open_activity(id));

drop policy if exists "activity_members: admin all" on public.activity_members;
create policy "activity_members: admin all" on public.activity_members
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "activity_members: read own" on public.activity_members;
create policy "activity_members: read own" on public.activity_members
  for select to authenticated
  using (user_id = auth.uid() and public.is_approved_member());

drop policy if exists "trip_details: admin all" on public.trip_details;
create policy "trip_details: admin all" on public.trip_details
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "trip_details: members read own" on public.trip_details;
create policy "trip_details: members read own" on public.trip_details
  for select to authenticated
  using (public.can_open_activity(activity_id));

drop policy if exists "trip_plan: admin all" on public.trip_plan;
create policy "trip_plan: admin all" on public.trip_plan
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "trip_plan: members read own" on public.trip_plan;
create policy "trip_plan: members read own" on public.trip_plan
  for select to authenticated
  using (public.can_open_activity(activity_id));

drop policy if exists "learning_path_details: admin all" on public.learning_path_details;
create policy "learning_path_details: admin all" on public.learning_path_details
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "learning_path_details: members read own" on public.learning_path_details;
create policy "learning_path_details: members read own" on public.learning_path_details
  for select to authenticated
  using (public.can_open_activity(activity_id));

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.activities, public.activity_members, public.trip_details,
              public.trip_plan, public.learning_path_details
  from anon, authenticated;

grant select, insert, update, delete on public.activities, public.activity_members,
      public.trip_details, public.trip_plan to authenticated;
-- The bank column is set here in SQL, not from the page.
grant select, insert, delete on public.learning_path_details to authenticated;
grant update (subject) on public.learning_path_details to authenticated;

revoke execute on function public.can_open_activity(uuid),
       public.create_activity(text, text, date, date, jsonb),
       public.details_match_type(), public.activity_type_fixed()
  from public, anon;
grant execute on function public.can_open_activity(uuid),
      public.create_activity(text, text, date, date, jsonb)
  to authenticated;
