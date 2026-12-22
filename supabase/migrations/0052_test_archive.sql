-- flawless 0052: past tests leave the Parent tab's cards and go to an archive, with the real grade
-- (run after 0051).
--
-- A learning path's card on the Parent tab is about getting ready for its test. Once the test day
-- comes, the card has nothing left to say, so the page shows it under "Past tests" instead: how ready
-- the student was, the plan effort, the practice tests and simulations and their grades, the written
-- answers, the minutes and the chat, as they stood on the test day, and a box for the grade the
-- student really got, so the two can be compared.
--
-- public.parent_test_archive(student) keeps one row per student, path and test date
-- (learn.test_archive). The row is taken when a parent opens the Parent tab on the test day or after,
-- and it is taken again on every visit during the test day; from the next day on it stays as it is.
-- Practice, minutes, written answers and chat count only what happened up to the end of the test day.
-- Readiness and effort are the numbers school_dashboard gives when the row is taken: if the first
-- visit comes after the test day, they are that day's.
--
-- public.test_archive_grade(row, grade, note) saves the real grade (0-100, or none) and a short note.
-- Only a parent on the path, or the admin, sees or grades the rows. Safe to run again.

create table if not exists learn.test_archive (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references auth.users (id) on delete cascade,
  activity_id  uuid not null references public.activities (id) on delete cascade,
  test_id      bigint,
  test_date    date not null,
  name         text not null,
  snapshot     jsonb not null,
  taken_at     timestamptz not null default now(),
  real_grade   int check (real_grade between 0 and 100),
  real_note    text check (char_length(real_note) <= 200),
  graded_by    uuid references auth.users (id) on delete set null,
  graded_at    timestamptz,
  unique (user_id, activity_id, test_date)
);

alter table learn.test_archive enable row level security;
revoke all on learn.test_archive from anon, authenticated;

-- What the archive keeps of a path for one student, counted up to the end of p_day.
create or replace function learn.test_archive_counts(p_user uuid, p_path uuid, p_test bigint, p_bank text, p_day date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'attempts', (select coalesce(jsonb_agg(jsonb_build_object(
                          'kind', a.kind, 'grade', a.grade, 'day', learn.day_of(a.submitted_at), 'timed_out', a.timed_out)
                        order by a.submitted_at), '[]'::jsonb)
                 from learn.attempts a
                 where a.user_id = p_user and a.test_id = p_test and a.submitted_at is not null
                   and learn.day_of(a.submitted_at) <= p_day),
    'written', (select jsonb_build_object('checked', count(*), 'avg', round(avg(w.grade)))
                from learn.written_work w
                where w.user_id = p_user and w.test_id = p_test and w.state = 'checked' and w.grade is not null
                  and w.day <= p_day),
    'answers', (select count(*) from learn.answers x
                where p_bank is not null and x.user_id = p_user and x.bank_id = p_bank
                  and learn.day_of(x.answered_at) <= p_day),
    'seconds', (select coalesce(sum(l.seconds), 0) from learn.time_log l
                where l.user_id = p_user and l.activity_id = p_path and l.day <= p_day),
    'days', (select count(*) from learn.time_log l
             where l.user_id = p_user and l.activity_id = p_path and l.day <= p_day and l.seconds >= 60),
    'chat', (select jsonb_build_object(
                      'messages', count(*),
                      'answers', count(*) filter (where u.verdict in ('right', 'partly', 'wrong')),
                      'right', count(*) filter (where u.verdict = 'right'))
             from public.path_ask_usage u
             where u.activity_id = p_path and u.user_id = p_user and u.ok is true
               and (u.asked_at at time zone 'Asia/Jerusalem')::date <= p_day));
$$;

create or replace function public.parent_test_archive(p_user uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := learn.today();
  v_dash jsonb;
  s jsonb;
  v_path uuid;
  v_day date;
  t learn.tests;
  v_bank text;
begin
  if not (public.is_admin() or public.is_parent_of(p_user)) then
    raise exception 'only an admin or a parent on their learning path can do this' using errcode = '42501';
  end if;
  -- the paths this person may see for that student, as the Parent tab's cards show them
  v_dash := public.school_dashboard(p_user);
  for s in select x from jsonb_array_elements(coalesce(v_dash->'subjects', '[]'::jsonb)) x
  loop
    continue when s->'test' is null or jsonb_typeof(s->'test') <> 'object' or s->'test'->>'date' is null;
    v_day := (s->'test'->>'date')::date;
    continue when v_day > v_today;
    v_path := (s->>'id')::uuid;
    -- kept as it was once the test day is over
    continue when exists (select 1 from learn.test_archive r
                          where r.user_id = p_user and r.activity_id = v_path and r.test_date = v_day and v_day < v_today);
    select * into t from learn.tests tt where tt.path_id = v_path;
    select d.bank into v_bank from public.learning_path_details d where d.activity_id = v_path;
    insert into learn.test_archive (user_id, activity_id, test_id, test_date, name, snapshot)
    values (p_user, v_path, t.id, v_day, coalesce(s->>'name', ''),
            jsonb_build_object(
              'subject', s->>'subject',
              'test', s->'test',
              'crowns', s->'crowns',
              'taken_on', v_today)
            || learn.test_archive_counts(p_user, v_path, t.id, v_bank, v_day))
    on conflict (user_id, activity_id, test_date) do update
      set snapshot = excluded.snapshot, name = excluded.name, test_id = excluded.test_id, taken_at = now()
      where learn.test_archive.test_date >= v_today;
  end loop;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', r.id, 'path_id', r.activity_id, 'name', coalesce(a.name, r.name), 'test_date', r.test_date,
             'today', r.test_date = v_today, 'snapshot', r.snapshot, 'taken_at', r.taken_at,
             'real_grade', r.real_grade, 'real_note', r.real_note, 'graded_at', r.graded_at)
           order by r.test_date desc, coalesce(a.name, r.name)), '[]'::jsonb)
    from learn.test_archive r
    left join public.activities a on a.id = r.activity_id
    where r.user_id = p_user
      and (public.is_admin()
           or exists (select 1 from public.activity_members pm
                      where pm.activity_id = r.activity_id and pm.user_id = auth.uid() and pm.role = 'parent')));
end;
$$;

create or replace function public.test_archive_grade(p_id bigint, p_grade int, p_note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r learn.test_archive;
begin
  select * into r from learn.test_archive x where x.id = p_id;
  if r.id is null or not (public.is_admin()
      or (public.is_approved_member()
          and exists (select 1 from public.activity_members pm
                      where pm.activity_id = r.activity_id and pm.user_id = auth.uid() and pm.role = 'parent'))) then
    raise exception 'only a parent on this learning path can do this' using errcode = '42501';
  end if;
  if p_grade is not null and (p_grade < 0 or p_grade > 100) then
    raise exception 'a grade is a number from 0 to 100' using errcode = '22023';
  end if;
  update learn.test_archive
     set real_grade = p_grade,
         real_note = nullif(left(btrim(coalesce(p_note, '')), 200), ''),
         graded_by = case when p_grade is null then null else auth.uid() end,
         graded_at = case when p_grade is null then null else now() end
   where id = p_id
  returning * into r;
  return jsonb_build_object('id', r.id, 'real_grade', r.real_grade, 'real_note', r.real_note, 'graded_at', r.graded_at);
end;
$$;

revoke all on function learn.test_archive_counts(uuid, uuid, bigint, text, date) from public, anon, authenticated;
revoke all on function public.parent_test_archive(uuid), public.test_archive_grade(bigint, int, text) from public, anon;
grant execute on function public.parent_test_archive(uuid), public.test_archive_grade(bigint, int, text) to authenticated;
