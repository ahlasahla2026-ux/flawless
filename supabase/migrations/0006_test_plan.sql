-- flawless: a test to prepare for, the mathly way (github.com/wzender/mathly, mathly2/realtests.py,
-- exam.py, attempts.py, readiness.py, forecast.py).
--
-- Run once in Supabase after 0004/0005, then 0007_written_questions_data.sql. Safe to run again.
-- Nothing existing is dropped or changed.
--
--   * learn.tests: one test per learning path (the admin sets the date and the lessons it covers).
--     Setting it makes the plan: a practice test every week counted back from 9 days before, then
--     simulations 7 and 3 days before and a practice test 2 days before (realtests.suggested_plan).
--     Every other day before the test is daily practice: 1 round of 10 answers, 2 in the last week,
--     3 in the last three days, in the test's lesson with the fewest crowns, plus one written question.
--   * learn.attempts: practice tests (balanced, focus on weak skills, or skills you pick) and
--     simulations (all the material, timed, more hard questions). Multiple choice, checked here, and
--     wrong answers go to the review list (חזרה).
--   * Readiness: one number 0-100. It starts at 20% of the share of the test's skills with a crown,
--     and every handed-in test pulls it toward its grade, only up: a simulation closes 60% of the gap,
--     a practice test 30%, a test on skills you picked 15%.
--   * learn.written / learn.written_work: the written questions (from the lessons' worksheets) and
--     each day's photographed answer, checked by AI in the check-written Edge Function.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists learn.tests (
  id          bigint generated always as identity primary key,
  path_id     uuid not null unique references public.learning_paths(id) on delete cascade,
  test_date   date not null,
  lessons     text[] not null check (cardinality(lessons) between 1 and 200),
  questions   int not null default 12 check (questions between 1 and 40),
  minutes     int not null default 45 check (minutes between 5 and 180),
  plan        jsonb not null default '[]'::jsonb,   -- [{day: "YYYY-MM-DD", kind: "practice"|"simulation"}]
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists learn.attempts (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  test_id       bigint not null references learn.tests(id) on delete cascade,
  kind          text not null check (kind in ('practice', 'simulation')),
  mode          text not null check (mode in ('balanced', 'focus', 'manual', 'simulation')),
  questions     jsonb not null,                    -- [{skill_id, key}]
  answers       jsonb not null default '{}'::jsonb, -- {key: choice index}
  started_at    timestamptz not null default now(),
  due_at        timestamptz,                        -- simulations only
  submitted_at  timestamptz,
  grade         int,
  timed_out     boolean not null default false
);
create index if not exists attempts_by_user on learn.attempts (user_id, test_id, id);

create table if not exists learn.written (
  bank_id     text not null references learn.banks(id) on delete cascade,
  key         text not null,                -- "<lesson>:<number>"
  lesson_id   text not null,
  position    int  not null,
  question    text not null,
  answer      text not null,
  steps       jsonb not null default '[]'::jsonb,
  figure      text,
  book        jsonb,
  skills      text[] not null default '{}',
  is_proof    boolean not null default false,
  primary key (bank_id, key)
);

create table if not exists learn.written_work (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references auth.users(id) on delete cascade,
  test_id      bigint not null references learn.tests(id) on delete cascade,
  day          date not null,
  bank_id      text not null,
  written_key  text not null,
  state        text not null default 'ready' check (state in ('ready', 'checking', 'checked')),
  checks       int not null default 0,
  grade        int check (grade between 0 and 100),
  verdict      text,
  feedback     text,
  next_step    text,
  solution     text,
  created_at   timestamptz not null default now(),
  claimed_at   timestamptz,
  checked_at   timestamptz,
  unique (user_id, test_id, day)
);

alter table learn.tests        enable row level security;
alter table learn.attempts     enable row level security;
alter table learn.written      enable row level security;
alter table learn.written_work enable row level security;
revoke all on all tables in schema learn from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers (not callable from the browser)
-- ---------------------------------------------------------------------------

-- Days are Israel days, as in mathly.
create or replace function learn.today()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'Asia/Jerusalem')::date;
$$;

create or replace function learn.day_of(t timestamptz)
returns date language sql stable set search_path = '' as $$
  select (t at time zone 'Asia/Jerusalem')::date;
$$;

-- Rounds of 10 answers a day by the days left (forecast.mission_rounds).
create or replace function learn.mission_rounds(days_left int)
returns int language sql immutable set search_path = '' as $$
  select case when days_left <= 0 then 0 when days_left <= 3 then 3 when days_left <= 7 then 2 else 1 end;
$$;

-- The plan made when a test is set (realtests.suggested_plan).
create or replace function learn.suggested_plan(p_test date, p_start date)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  d date := p_test - 9;
  items jsonb := '{}'::jsonb;   -- day -> kind
begin
  while d > p_start loop
    items := items || jsonb_build_object(d::text, 'practice');
    d := d - 7;
  end loop;
  if p_test - 7 >= p_start then items := items || jsonb_build_object((p_test - 7)::text, 'simulation'); end if;
  if p_test - 3 >= p_start then items := items || jsonb_build_object((p_test - 3)::text, 'simulation'); end if;
  if p_test - 2 >= p_start then items := items || jsonb_build_object((p_test - 2)::text, 'practice'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('day', x.key, 'kind', x.value #>> '{}') order by x.key)
    from (select * from jsonb_each(items) order by key desc limit 12) x), '[]'::jsonb);
end;
$$;

-- The test of a path the signed-in person may use (path_bank checks that), or null.
create or replace function learn.path_test(p_path uuid)
returns learn.tests language plpgsql stable security definer set search_path = '' as $$
declare
  t learn.tests;
begin
  perform learn.path_bank(p_path);
  select * into t from learn.tests where path_id = p_path;
  return t;
end;
$$;

-- The test's skills that have questions, in the bank's order.
create or replace function learn.covered(p_test learn.tests, p_bank text)
returns table (skill_id text, lesson_id text, pos int)
language sql stable security definer set search_path = '' as $$
  select s.id, s.lesson_id, s.position from learn.skills s
  where s.bank_id = p_bank and s.lesson_id = any (p_test.lessons)
    and exists (select 1 from learn.questions q where q.bank_id = s.bank_id and q.skill_id = s.id)
  order by s.position;
$$;

create or replace function learn.is_right(p_bank text, p_key text, p_answer jsonb)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select coalesce((q.choices -> (p_answer #>> '{}')::int ->> 'correct')::boolean, false)
    from learn.questions q
    where q.bank_id = p_bank and q.key = p_key
      and jsonb_typeof(p_answer) = 'number'
      and (p_answer #>> '{}')::int between 0 and jsonb_array_length(q.choices) - 1), false);
$$;

-- Grade an attempt, put its wrong and unanswered questions on the review list.
create or replace function learn.hand_in(p_id bigint, p_timed_out boolean)
returns learn.attempts language plpgsql volatile security definer set search_path = '' as $$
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
  select lp.bank into v_bank from learn.tests t join public.learning_paths lp on lp.id = t.path_id where t.id = a.test_id;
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

-- A simulation past its time is handed in with the answers saved so far (attempts.settle).
create or replace function learn.settle(p_user uuid, p_test bigint)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  r record;
begin
  for r in select id from learn.attempts
           where user_id = p_user and test_id = p_test and submitted_at is null
             and due_at is not null and now() >= due_at loop
    perform learn.hand_in(r.id, true);
  end loop;
end;
$$;

-- The readiness number (readiness.py). p_except leaves one attempt out (the "before" of a hand-in).
create or replace function learn.readiness(p_user uuid, p_test learn.tests, p_bank text, p_except bigint default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_covered int;
  v_mastered int;
  v_share numeric;
  v_value numeric;
  v_gain numeric;
  r record;
  v_number int;
  v_label text;
  v_next jsonb;
begin
  select count(*), count(*) filter (where p.mastered_at is not null)
    into v_covered, v_mastered
  from learn.covered(p_test, p_bank) c
  left join learn.progress p on p.user_id = p_user and p.bank_id = p_bank and p.skill_id = c.skill_id;
  v_share := case when v_covered > 0 then v_mastered::numeric / v_covered else 0 end;
  v_value := 20 * v_share;
  for r in select a.mode, a.grade from learn.attempts a
           where a.user_id = p_user and a.test_id = p_test.id and a.submitted_at is not null
             and a.grade is not null and a.id is distinct from p_except
           order by a.submitted_at, a.id loop
    v_gain := case r.mode when 'simulation' then 0.6 when 'manual' then 0.15 else 0.3 end;
    if r.grade > v_value then
      v_value := v_value + v_gain * (r.grade - v_value);
    end if;
  end loop;
  v_number := greatest(0, least(100, floor(v_value + 0.5)::int));
  v_label := case when v_number >= 85 then 'מוכנים' when v_number >= 70 then 'כמעט שם'
                  when v_number >= 40 then 'בדרך' else 'מתחילים' end;
  v_next := case when v_number < 40 then jsonb_build_object('at', 40, 'name', 'בדרך', 'left', 40 - v_number)
                 when v_number < 70 then jsonb_build_object('at', 70, 'name', 'כמעט שם', 'left', 70 - v_number)
                 when v_number < 85 then jsonb_build_object('at', 85, 'name', 'מוכנים', 'left', 85 - v_number)
                 else null end;
  return jsonb_build_object(
    'number', v_number, 'label', v_label, 'next', v_next,
    'mastered', v_mastered, 'covered', v_covered,
    'can_add', jsonb_build_object(
      'practice', greatest(0, floor(0.3 * (100 - v_value) + 0.5)::int),
      'manual', greatest(0, floor(0.15 * (100 - v_value) + 0.5)::int),
      'simulation', greatest(0, floor(0.6 * (100 - v_value) + 0.5)::int)));
end;
$$;

-- The skills a focused practice test uses: those that lost points in a graded test, or still being learned.
create or replace function learn.focus_skills(p_user uuid, p_test learn.tests, p_bank text)
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(c.skill_id order by c.pos), '{}')
  from learn.covered(p_test, p_bank) c
  left join learn.progress p on p.user_id = p_user and p.bank_id = p_bank and p.skill_id = c.skill_id
  where (p.started_at is not null and p.mastered_at is null)
     or exists (select 1 from learn.attempts a, jsonb_array_elements(a.questions) q
                where a.user_id = p_user and a.test_id = p_test.id and a.grade is not null
                  and q->>'skill_id' = c.skill_id
                  and not learn.is_right(p_bank, q->>'key', a.answers -> (q->>'key')));
$$;

-- Draw a test (exam.py's picker): one question per skill, round after round over the skills in a random
-- order, medium and hard questions with p_hard of them hard (easy ones only when nothing else is left),
-- questions this person had less often in this test first, then ones written after the class book.
create or replace function learn.draw(p_user uuid, p_test bigint, p_bank text, p_skills text[], p_n int, p_hard numeric)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_order text[];
  v_target int := floor(p_n * p_hard + 0.5)::int;
  v_taken jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  v_hard int := 0;
  v_easy boolean;
  v_progress boolean;
  v_skill text;
  v_want_hard boolean;
  v_key text;
  v_level int;
begin
  select array_agg(s order by random()) into v_order from unnest(p_skills) s;
  if v_order is null then
    return '[]'::jsonb;
  end if;
  foreach v_easy in array array[false, true] loop
    v_progress := true;
    while jsonb_array_length(v_taken) < p_n and v_progress loop
      v_progress := false;
      foreach v_skill in array v_order loop
        exit when jsonb_array_length(v_taken) >= p_n;
        v_want_hard := v_hard * p_n < v_target * (jsonb_array_length(v_taken) + 1);
        select q.key, q.level into v_key, v_level
        from learn.questions q
        left join lateral (
          select count(*) as used from learn.attempts a, jsonb_array_elements(a.questions) x
          where a.user_id = p_user and a.test_id = p_test and x->>'key' = q.key) u on true
        where q.bank_id = p_bank and q.skill_id = v_skill and not (q.key = any (v_seen))
          and (q.level in (2, 3) or (v_easy and q.level = 1))
        order by u.used, (q.book is null),
                 case q.level when 3 then (case when v_want_hard then 0 else 1 end)
                              when 2 then (case when v_want_hard then 1 else 0 end)
                              else 2 end,
                 random()
        limit 1;
        if found then
          v_seen := v_seen || v_key;
          v_taken := v_taken || jsonb_build_object('skill_id', v_skill, 'key', v_key);
          v_hard := v_hard + (v_level = 3)::int;
          v_progress := true;
        end if;
      end loop;
    end loop;
  end loop;
  return coalesce((select jsonb_agg(e order by random()) from jsonb_array_elements(v_taken) e), '[]'::jsonb);
end;
$$;

-- An attempt as the browser may see it: questions without the right answer, the answers given so far.
create or replace function learn.attempt_view(a learn.attempts, p_bank text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'mode', a.mode,
    'title', case a.mode when 'simulation' then 'מבחן סימולציה' when 'focus' then 'מבחן תרגול ממוקד'
                         when 'manual' then 'מבחן תרגול בבחירה' else 'מבחן תרגול מאוזן' end,
    'due_at', a.due_at, 'started_at', a.started_at, 'submitted', a.submitted_at is not null,
    'answers', a.answers,
    'questions', (select coalesce(jsonb_agg(learn.serve(q) order by x.i), '[]'::jsonb)
                  from jsonb_array_elements(a.questions) with ordinality x(v, i)
                  join learn.questions q on q.bank_id = p_bank and q.key = x.v->>'key'));
$$;

-- What the student sees after a hand-in (attempts.result): never the right choice.
create or replace function learn.attempt_result(a learn.attempts, p_bank text)
returns jsonb language sql stable security definer set search_path = '' as $$
  with qs as (
    select x.i, x.v->>'key' as key, x.v->>'skill_id' as skill_id, a.answers -> (x.v->>'key') as answer,
           learn.is_right(p_bank, x.v->>'key', a.answers -> (x.v->>'key')) as right_
    from jsonb_array_elements(a.questions) with ordinality x(v, i)
  ),
  missed as (
    select qs.i, qs.skill_id, s.name as skill_name, q.question,
           case when jsonb_typeof(qs.answer) = 'number' then q.choices -> (qs.answer #>> '{}')::int ->> 'text' end as picked,
           m.name as m_name, m.tip as m_tip
    from qs
    join learn.questions q on q.bank_id = p_bank and q.key = qs.key
    join learn.skills s on s.bank_id = p_bank and s.id = qs.skill_id
    left join learn.mistakes m on m.bank_id = p_bank and jsonb_typeof(qs.answer) = 'number'
      and m.id = q.choices -> (qs.answer #>> '{}')::int ->> 'mistake'
    where not qs.right_
  )
  select jsonb_build_object(
    'id', a.id, 'grade', a.grade, 'timed_out', a.timed_out,
    'right', (select count(*) from qs where right_), 'total', (select count(*) from qs),
    'lost_skills', coalesce((select jsonb_agg(jsonb_build_object('id', skill_id, 'name', skill_name, 'missed', n) order by n desc, skill_name)
                             from (select skill_id, skill_name, count(*) n from missed group by skill_id, skill_name) l), '[]'::jsonb),
    'missed', coalesce((select jsonb_agg(jsonb_build_object(
                 'skill_id', skill_id, 'skill_name', skill_name, 'question', question, 'picked', picked,
                 'mistake', case when m_name is null then null else jsonb_build_object('name', m_name, 'tip', m_tip) end)
               order by i) from missed), '[]'::jsonb));
$$;

-- The written question pool of a test (realtests.proof_pool): the lessons take turns.
create or replace function learn.written_pool(p_test learn.tests, p_bank text)
returns table (key text, n int)
language sql stable security definer set search_path = '' as $$
  select w.key, (row_number() over (order by w.position, array_position(p_test.lessons, w.lesson_id)))::int
  from learn.written w
  where w.bank_id = p_bank and w.lesson_id = any (p_test.lessons);
$$;

create or replace function learn.written_view(w learn.written_work)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', w.id, 'day', w.day, 'state', w.state, 'checks', w.checks, 'checks_left', greatest(0, 3 - w.checks),
    'grade', w.grade, 'verdict', w.verdict, 'feedback', w.feedback, 'next_step', w.next_step,
    'solution', case when w.state = 'checked' then w.solution end,
    'question', q.question, 'figure', q.figure, 'book', q.book, 'is_proof', q.is_proof,
    'lesson', (select l.name from learn.lessons l where l.bank_id = q.bank_id and l.id = q.lesson_id))
  from learn.written q where q.bank_id = w.bank_id and q.key = w.written_key;
$$;

revoke all on all functions in schema learn from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- What the page calls
-- ---------------------------------------------------------------------------

-- The admin sets (or changes) the path's test; the plan is made again from today.
create or replace function public.learn_set_test(p_path uuid, p_date date, p_lessons text[],
                                                 p_questions int default 12, p_minutes int default 45)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_lessons text[];
begin
  if not public.is_admin() then
    raise exception 'only an admin can set the test' using errcode = '42501';
  end if;
  if p_date is null or p_date <= learn.today() then
    raise exception 'the test date has to be after today';
  end if;
  select array_agg(l.id order by l.position) into v_lessons
  from learn.lessons l where l.bank_id = v_bank and l.id = any (p_lessons);
  if v_lessons is null then
    raise exception 'pick at least one lesson';
  end if;
  insert into learn.tests (path_id, test_date, lessons, questions, minutes, plan)
  values (p_path, p_date, v_lessons, coalesce(p_questions, 12), coalesce(p_minutes, 45),
          learn.suggested_plan(p_date, learn.today()))
  on conflict (path_id) do update
    set test_date = excluded.test_date, lessons = excluded.lessons, questions = excluded.questions,
        minutes = excluded.minutes, plan = excluded.plan, updated_at = now();
  return public.learn_test_card(p_path);
end;
$$;

-- The admin removes the path's test (and the attempts and written work that belong to it).
create or replace function public.learn_remove_test(p_path uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform learn.path_bank(p_path);
  if not public.is_admin() then
    raise exception 'only an admin can remove the test' using errcode = '42501';
  end if;
  delete from learn.tests where path_id = p_path;
end;
$$;

-- The test card: readiness, the plan day by day, today's step, what a practice test can use.
create or replace function public.learn_test_card(p_path uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_today date := learn.today();
  v_start date;
  d date;
  v_plan jsonb;
  v_kind text;
  v_rows jsonb := '[]'::jsonb;
  v_pool int;
  v_left int;
  v_lesson jsonb;
  v_need int;
  v_answers int;
  v_work learn.written_work;
  v_needed boolean;
  v_done boolean;
  v_open learn.attempts;
begin
  if t.id is null then
    return null;
  end if;
  perform learn.settle(v_uid, t.id);

  -- the daily practice's lesson: the test's lesson with the smallest share of crowns
  select jsonb_build_object('id', l.id, 'name', l.name, 'skill', (
           select s.id from learn.skills s
           left join learn.progress p on p.user_id = v_uid and p.bank_id = s.bank_id and p.skill_id = s.id
           where s.bank_id = l.bank_id and s.lesson_id = l.id
           order by (p.mastered_at is not null), s.position limit 1))
    into v_lesson
  from learn.lessons l
  left join lateral (
    select count(*) filter (where p.mastered_at is not null)::numeric / greatest(count(*), 1) as share
    from learn.skills s
    left join learn.progress p on p.user_id = v_uid and p.bank_id = s.bank_id and p.skill_id = s.id
    where s.bank_id = l.bank_id and s.lesson_id = l.id) m on true
  where l.bank_id = v_bank and l.id = any (t.lessons)
  order by m.share, array_position(t.lessons, l.id)
  limit 1;

  select count(*) into v_pool from learn.written_pool(t, v_bank);
  v_left := v_pool - (select count(*) from learn.written_work w where w.user_id = v_uid and w.test_id = t.id);

  v_plan := (select coalesce(jsonb_object_agg(i->>'day', i->>'kind'), '{}'::jsonb) from jsonb_array_elements(t.plan) i);
  v_start := least(v_today, learn.day_of(t.created_at),
                   (select min((i->>'day')::date) from jsonb_array_elements(t.plan) i));
  d := v_start;
  while d < t.test_date loop
    v_kind := v_plan ->> d::text;
    if v_kind is not null then
      v_done := exists (select 1 from learn.attempts a
                        where a.user_id = v_uid and a.test_id = t.id and a.kind = v_kind
                          and a.submitted_at is not null and learn.day_of(a.submitted_at) = d);
      v_rows := v_rows || jsonb_build_object('day', d, 'kind', v_kind,
        'title', case v_kind when 'simulation' then 'מבחן סימולציה' else 'מבחן תרגול' end, 'done', v_done);
    else
      v_need := learn.mission_rounds(t.test_date - d) * 10;
      select count(*) into v_answers
      from learn.answers a
      join learn.skills s on s.bank_id = a.bank_id and s.id = a.skill_id
      where a.user_id = v_uid and a.bank_id = v_bank and s.lesson_id = any (t.lessons)
        and learn.day_of(a.answered_at) = d;
      select * into v_work from learn.written_work w where w.user_id = v_uid and w.test_id = t.id and w.day = d;
      v_needed := v_pool > 0 and (v_work.id is not null or v_left > 0);
      if v_work.id is null and v_needed then
        v_left := v_left - 1;
      end if;
      v_done := v_answers >= v_need and (not v_needed or coalesce(v_work.state = 'checked', false));
      v_rows := v_rows || jsonb_build_object('day', d, 'kind', 'daily',
        'title', case v_need when 10 then 'סבב אחד' else (v_need / 10) || ' סבבים' end
                 || case when v_needed then ' + שאלה כתובה' else '' end,
        'done', v_done, 'need', v_need, 'answers', v_answers, 'rounds_ok', v_answers >= v_need,
        'written_needed', v_needed,
        'written', case when v_work.id is null then null
                        else jsonb_build_object('id', v_work.id, 'state', v_work.state, 'grade', v_work.grade) end);
    end if;
    d := d + 1;
  end loop;

  select * into v_open from learn.attempts a
  where a.user_id = v_uid and a.test_id = t.id and a.submitted_at is null
  order by a.id desc limit 1;

  return jsonb_build_object(
    'id', t.id, 'date', t.test_date, 'today', v_today, 'days_left', t.test_date - v_today,
    'questions', t.questions, 'minutes', t.minutes,
    'lessons', (select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name) order by array_position(t.lessons, l.id))
                from learn.lessons l where l.bank_id = v_bank and l.id = any (t.lessons)),
    'readiness', learn.readiness(v_uid, t, v_bank),
    'plan', v_rows,
    'daily_lesson', v_lesson,
    'written_pool', v_pool,
    'focus_available', cardinality(learn.focus_skills(v_uid, t, v_bank)) > 0,
    'skills', (select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'lesson', l.name,
                                                   'mastered', p.mastered_at is not null) order by s.position)
               from learn.covered(t, v_bank) c
               join learn.skills s on s.bank_id = v_bank and s.id = c.skill_id
               join learn.lessons l on l.bank_id = v_bank and l.id = s.lesson_id
               left join learn.progress p on p.user_id = v_uid and p.bank_id = v_bank and p.skill_id = s.id),
    'open', case when v_open.id is null then null
                 else jsonb_build_object('id', v_open.id, 'kind', v_open.kind, 'mode', v_open.mode, 'due_at', v_open.due_at) end,
    'handed_in', (select count(*) from learn.attempts a where a.user_id = v_uid and a.test_id = t.id and a.submitted_at is not null));
end;
$$;

-- Start a practice test (balanced, focus or manual) or a simulation; an open one of the same kind resumes.
create or replace function public.learn_start_test(p_path uuid, p_mode text, p_skills text[] default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_skills text[];
  v_n int;
  v_drawn jsonb;
  a learn.attempts;
begin
  if t.id is null then
    raise exception 'no test is set for this path yet';
  end if;
  if p_mode not in ('balanced', 'focus', 'manual', 'simulation') then
    raise exception 'unknown kind of test';
  end if;
  perform learn.settle(v_uid, t.id);
  if p_mode <> 'manual' then
    select * into a from learn.attempts
    where user_id = v_uid and test_id = t.id and mode = p_mode and submitted_at is null
    order by id desc limit 1;
    if found then
      return learn.attempt_view(a, v_bank);
    end if;
  end if;

  if p_mode = 'focus' then
    v_skills := learn.focus_skills(v_uid, t, v_bank);
    v_n := 15;
    if cardinality(v_skills) = 0 then
      raise exception 'אין כרגע מיומנויות שהתקשיתם בהן. נסו מבחן מאוזן או סימולציה.';
    end if;
  elsif p_mode = 'manual' then
    select array_agg(c.skill_id) into v_skills
    from learn.covered(t, v_bank) c where c.skill_id = any (coalesce(p_skills, '{}'));
    v_n := t.questions;
    if v_skills is null then
      raise exception 'בחרו לפחות מיומנות אחת מהחומר של המבחן';
    end if;
  else
    select array_agg(c.skill_id) into v_skills from learn.covered(t, v_bank) c;
    v_n := t.questions;
  end if;

  v_drawn := learn.draw(v_uid, t.id, v_bank, v_skills, v_n, case when p_mode = 'simulation' then 0.6 else 0.4 end);
  if jsonb_array_length(v_drawn) = 0 then
    raise exception 'אין עדיין שאלות בחומר של המבחן';
  end if;
  insert into learn.attempts (user_id, test_id, kind, mode, questions, due_at)
  values (v_uid, t.id, case when p_mode = 'simulation' then 'simulation' else 'practice' end, p_mode, v_drawn,
          case when p_mode = 'simulation' then now() + make_interval(mins => t.minutes) end)
  returning * into a;
  return learn.attempt_view(a, v_bank);
end;
$$;

-- Open an attempt: the questions while it's open, the result once handed in.
create or replace function public.learn_attempt(p_path uuid, p_id bigint)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  a learn.attempts;
begin
  perform learn.settle(auth.uid(), t.id);
  select * into a from learn.attempts where id = p_id and user_id = auth.uid() and test_id = t.id;
  if not found then
    raise exception 'no such test';
  end if;
  if a.submitted_at is null then
    return learn.attempt_view(a, v_bank);
  end if;
  return learn.attempt_view(a, v_bank) || jsonb_build_object('result', learn.attempt_result(a, v_bank));
end;
$$;

-- Save one answer of an open attempt (it can be changed until the hand-in).
create or replace function public.learn_attempt_answer(p_path uuid, p_id bigint, p_key text, p_choice int)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  a learn.attempts;
begin
  perform learn.settle(auth.uid(), t.id);
  select * into a from learn.attempts where id = p_id and user_id = auth.uid() and test_id = t.id for update;
  if not found then
    raise exception 'no such test';
  end if;
  if a.submitted_at is not null then
    raise exception 'the test was already handed in' using errcode = 'P0001';
  end if;
  if not exists (select 1 from jsonb_array_elements(a.questions) q where q->>'key' = p_key)
     or p_choice is null or p_choice < 0
     or p_choice >= (select jsonb_array_length(q.choices) from learn.questions q where q.bank_id = v_bank and q.key = p_key) then
    raise exception 'not a valid answer';
  end if;
  update learn.attempts set answers = answers || jsonb_build_object(p_key, p_choice) where id = p_id;
  return jsonb_build_object('saved', true);
end;
$$;

-- Hand in: the grade, what it did to readiness, the skills that lost points and the mistakes with tips.
create or replace function public.learn_attempt_submit(p_path uuid, p_id bigint)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  a learn.attempts;
  v_before jsonb;
  v_after jsonb;
begin
  select * into a from learn.attempts where id = p_id and user_id = auth.uid() and test_id = t.id;
  if not found then
    raise exception 'no such test';
  end if;
  a := learn.hand_in(p_id, a.due_at is not null and now() >= a.due_at);
  v_before := learn.readiness(auth.uid(), t, v_bank, a.id);
  v_after := learn.readiness(auth.uid(), t, v_bank);
  return learn.attempt_view(a, v_bank) || jsonb_build_object(
    'result', learn.attempt_result(a, v_bank),
    'readiness', jsonb_build_object('before', v_before->'number', 'after', v_after->'number',
      'gain', (v_after->>'number')::int - (v_before->>'number')::int, 'label', v_after->'label',
      'level_up', v_after->'label' <> v_before->'label', 'next', v_after->'next'));
end;
$$;

-- The written question of a day of the plan (a missed day can be made up, a coming one done early):
-- the one already given for that day, else the next of the pool not given yet.
create or replace function public.learn_written_day(p_path uuid, p_day date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  w learn.written_work;
  v_key text;
begin
  if t.id is null then
    raise exception 'no test is set for this path yet';
  end if;
  if p_day >= t.test_date then
    raise exception 'אין שאלה כתובה ביום המבחן או אחריו';
  end if;
  select * into w from learn.written_work where user_id = v_uid and test_id = t.id and day = p_day;
  if found then
    return learn.written_view(w);
  end if;
  select p.key into v_key from learn.written_pool(t, v_bank) p
  where p.key not in (select ww.written_key from learn.written_work ww where ww.user_id = v_uid and ww.test_id = t.id)
  order by p.n limit 1;
  if v_key is null then
    raise exception 'עשיתם כבר את כל השאלות הכתובות של המבחן הזה 🎉';
  end if;
  insert into learn.written_work (user_id, test_id, day, bank_id, written_key)
  values (v_uid, t.id, p_day, v_bank, v_key)
  on conflict (user_id, test_id, day) do nothing;
  select * into w from learn.written_work where user_id = v_uid and test_id = t.id and day = p_day;
  return learn.written_view(w);
end;
$$;

create or replace function public.learn_written(p_path uuid, p_id bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  w learn.written_work;
begin
  select * into w from learn.written_work where id = p_id and user_id = auth.uid() and test_id = t.id;
  if not found then
    raise exception 'no such written question';
  end if;
  return learn.written_view(w);
end;
$$;

-- For the check-written Edge Function only (service role): take a piece of work for checking.
-- Returns the question with its reference answer, or an error when it can't be checked now.
create or replace function public.learn_written_claim(p_user uuid, p_id bigint)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  w learn.written_work;
begin
  select * into w from learn.written_work where id = p_id and user_id = p_user for update;
  if not found then
    raise exception 'no such written question';
  end if;
  if w.checks >= 3 then
    raise exception 'כבר נבדקה 3 פעמים' using errcode = 'P0001';
  end if;
  if w.state = 'checking' and w.claimed_at > now() - interval '2 minutes' then
    raise exception 'הבדיקה כבר רצה' using errcode = 'P0001';
  end if;
  update learn.written_work set state = 'checking', claimed_at = now() where id = p_id;
  return (select jsonb_build_object('question', q.question, 'answer', q.answer, 'steps', q.steps,
                                    'figure', q.figure, 'is_proof', q.is_proof)
          from learn.written q where q.bank_id = w.bank_id and q.key = w.written_key);
end;
$$;

-- For the check-written Edge Function only: store a check's result (or put the work back on failure).
create or replace function public.learn_written_store(p_user uuid, p_id bigint, p_result jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  w learn.written_work;
  v_score int := (p_result->>'score')::int;
begin
  if p_result is null or p_result->>'verdict' is null then
    update learn.written_work set state = case when grade is null then 'ready' else 'checked' end
    where id = p_id and user_id = p_user returning * into w;
    return learn.written_view(w);
  end if;
  update learn.written_work
  set checks = checks + 1,
      state = case when v_score is null then (case when grade is null then 'ready' else 'checked' end) else 'checked' end,
      grade = coalesce(v_score, grade),
      verdict = p_result->>'verdict',
      feedback = p_result->>'feedback',
      next_step = p_result->>'next_step',
      solution = coalesce(p_result->>'solution', solution),
      checked_at = case when v_score is null then checked_at else now() end
  where id = p_id and user_id = p_user
  returning * into w;
  return learn.written_view(w);
end;
$$;

revoke execute on function public.learn_set_test(uuid, date, text[], int, int), public.learn_remove_test(uuid),
       public.learn_test_card(uuid), public.learn_start_test(uuid, text, text[]), public.learn_attempt(uuid, bigint),
       public.learn_attempt_answer(uuid, bigint, text, int), public.learn_attempt_submit(uuid, bigint),
       public.learn_written_day(uuid, date), public.learn_written(uuid, bigint),
       public.learn_written_claim(uuid, bigint), public.learn_written_store(uuid, bigint, jsonb)
  from public, anon, authenticated;
grant execute on function public.learn_set_test(uuid, date, text[], int, int), public.learn_remove_test(uuid),
      public.learn_test_card(uuid), public.learn_start_test(uuid, text, text[]), public.learn_attempt(uuid, bigint),
      public.learn_attempt_answer(uuid, bigint, text, int), public.learn_attempt_submit(uuid, bigint),
      public.learn_written_day(uuid, date), public.learn_written(uuid, bigint)
  to authenticated;
-- the check's two functions: the Edge Function only
grant execute on function public.learn_written_claim(uuid, bigint), public.learn_written_store(uuid, bigint, jsonb)
  to service_role;
