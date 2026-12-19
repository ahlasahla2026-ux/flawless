-- flawless: a parent's view of how each child is doing in school.
--
-- Run once in Supabase after 0010 (SQL Editor > New query > paste > Run). Safe to run again.
-- Nothing is dropped. One function keeps its name and result but moves its body:
-- public.learn_test_card now calls learn.test_card(user, path), so the parent's dashboard
-- and the child's own test card are worked out by exactly the same code.
--
--   * learn.time_log: minutes spent in a learning path, per person, per day (Israel days).
--     The page pings learn_ping about every 30 seconds while a learning-path screen is
--     open, on screen, and touched in the last 2 minutes. The database counts the time
--     between pings itself, at most 60 seconds per ping, and nothing after a gap of more
--     than 90 seconds, so a tab left open or a made-up ping can't add much. Time starts
--     counting from the day this runs; there is no history before it.
--   * public.school_dashboard(child): admins only. For every learning-path activity the
--     child is on: time this week (weeks start on Sunday) and each of the last 7 days,
--     exercises solved and how many right (practice answers and test questions),
--     readiness and days to the next test, the days of the test plan that were skipped,
--     and the weakest lessons. Plan days before the child was put on the path don't count.

-- ---------------------------------------------------------------------------
-- Time spent
-- ---------------------------------------------------------------------------

create table if not exists learn.time_log (
  user_id      uuid not null references auth.users (id) on delete cascade,
  activity_id  uuid not null references public.activities (id) on delete cascade,
  day          date not null,
  seconds      int  not null default 0 check (seconds between 0 and 86400),
  last_ping_at timestamptz not null default now(),
  primary key (user_id, activity_id, day)
);

alter table learn.time_log enable row level security;
revoke all on learn.time_log from public, anon, authenticated;

-- "I'm still here." Returns today's seconds on this path.
create or replace function public.learn_ping(p_path uuid)
returns int
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_bank text := learn.path_bank(p_path);   -- refuses anyone who can't open the path
  v_today date := learn.today();
  v_last timestamptz;
  v_add int := 0;
  v_total int;
begin
  -- the last ping on this path, on any day (a session can run past midnight)
  select max(l.last_ping_at) into v_last
  from learn.time_log l
  where l.user_id = v_uid and l.activity_id = p_path;

  if v_last is not null and now() - v_last <= interval '90 seconds' then
    v_add := least(60, greatest(0, floor(extract(epoch from now() - v_last))::int));
  end if;

  insert into learn.time_log as l (user_id, activity_id, day, seconds, last_ping_at)
  values (v_uid, p_path, v_today, v_add, now())
  on conflict (user_id, activity_id, day)
  do update set seconds = least(86400, l.seconds + excluded.seconds), last_ping_at = now()
  returning l.seconds into v_total;
  return v_total;
end;
$$;

-- ---------------------------------------------------------------------------
-- The test card, for any user (the body of 0006's learn_test_card, unchanged
-- except that the person is a parameter). path_test and path_bank still check
-- that the signed-in person may open the path.
-- ---------------------------------------------------------------------------

create or replace function learn.test_card(p_user uuid, p_path uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := p_user;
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

create or replace function public.learn_test_card(p_path uuid)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select learn.test_card(auth.uid(), p_path);
$$;

-- ---------------------------------------------------------------------------
-- The parent's dashboard
-- ---------------------------------------------------------------------------

create or replace function public.school_dashboard(p_user uuid)
returns jsonb
language plpgsql
volatile          -- the test card hands in simulations whose time ran out
security definer
set search_path = ''
as $$
declare
  v_today date := learn.today();
  v_week date;
  v_member public.members;
  r record;
  t learn.tests;
  v_card jsonb;
  v_subjects jsonb := '[]'::jsonb;
  v_days jsonb;
  v_ex jsonb;
  v_weak jsonb;
  v_crowns jsonb;
  v_last timestamptz;
begin
  if not public.is_admin() then
    raise exception 'only an admin can do this' using errcode = '42501';
  end if;
  select * into v_member from public.members m where m.user_id = p_user;
  if v_member.user_id is null then
    raise exception 'no such person in flawless' using errcode = 'P0002';
  end if;
  v_week := v_today - extract(dow from v_today)::int;   -- Sunday

  for r in
    select a.id, a.name, d.subject, d.bank, am.assigned_at
    from public.activity_members am
    join public.activities a on a.id = am.activity_id and a.type = 'learning_path'
    join public.learning_path_details d on d.activity_id = a.id
    where am.user_id = p_user
    order by a.name
  loop
    -- each of the last 7 days: minutes and practice answers
    select jsonb_agg(jsonb_build_object(
             'day', g.day,
             'seconds', coalesce((select l.seconds from learn.time_log l
                                  where l.user_id = p_user and l.activity_id = r.id and l.day = g.day), 0),
             'answers', (select count(*) from learn.answers x
                         where x.user_id = p_user and x.bank_id = r.bank and learn.day_of(x.answered_at) = g.day))
           order by g.day)
      into v_days
    from (select (v_today - i) as day from generate_series(0, 6) i) g;

    -- exercises: practice answers, plus the questions of handed-in tests
    with ex as (
      select learn.day_of(x.answered_at) as day, x.correct
      from learn.answers x
      where r.bank is not null and x.user_id = p_user and x.bank_id = r.bank
      union all
      select learn.day_of(a.submitted_at), learn.is_right(r.bank, q->>'key', a.answers -> (q->>'key'))
      from learn.attempts a
      join learn.tests tt on tt.id = a.test_id and tt.path_id = r.id
      cross join jsonb_array_elements(a.questions) q
      where a.user_id = p_user and a.submitted_at is not null)
    select jsonb_build_object(
             'week', count(*) filter (where day >= v_week),
             'week_right', count(*) filter (where day >= v_week and correct),
             'all', count(*),
             'all_right', count(*) filter (where correct))
      into v_ex
    from ex;

    t := null;
    select * into t from learn.tests tt where tt.path_id = r.id;
    v_card := case when t.id is not null and r.bank is not null then learn.test_card(p_user, r.id) end;

    -- crowns over the test's skills, or the whole bank when there's no test
    select jsonb_build_object('mastered', count(*) filter (where p.mastered_at is not null), 'total', count(*))
      into v_crowns
    from learn.skills s
    left join learn.progress p on p.user_id = p_user and p.bank_id = s.bank_id and p.skill_id = s.id
    where r.bank is not null and s.bank_id = r.bank
      and (t.id is null or s.lesson_id = any (t.lessons));

    -- weakest lessons: the test's lessons (or those practised) not fully crowned,
    -- fewest crowns first, then the lowest share of right answers
    select coalesce(jsonb_agg(w.j order by w.share, w.acc nulls first, w.pos), '[]'::jsonb)
      into v_weak
    from (
      select jsonb_build_object('id', l.id, 'name', l.name, 'skills', st.skills, 'crowned', st.crowned,
                                'answers', st.answers, 'right', st.right_n) as j,
             st.crowned::numeric / greatest(st.skills, 1) as share,
             case when st.answers > 0 then st.right_n::numeric / st.answers end as acc,
             l.position as pos
      from learn.lessons l
      cross join lateral (
        select count(*) as skills,
               count(*) filter (where p.mastered_at is not null) as crowned,
               (select count(*) from learn.answers x join learn.skills s2 on s2.bank_id = x.bank_id and s2.id = x.skill_id
                where x.user_id = p_user and x.bank_id = l.bank_id and s2.lesson_id = l.id) as answers,
               (select count(*) from learn.answers x join learn.skills s2 on s2.bank_id = x.bank_id and s2.id = x.skill_id
                where x.user_id = p_user and x.bank_id = l.bank_id and s2.lesson_id = l.id and x.correct) as right_n
        from learn.skills s
        left join learn.progress p on p.user_id = p_user and p.bank_id = s.bank_id and p.skill_id = s.id
        where s.bank_id = l.bank_id and s.lesson_id = l.id) st
      where r.bank is not null and l.bank_id = r.bank
        and st.crowned < st.skills
        and (case when t.id is not null then l.id = any (t.lessons) else st.answers > 0 end)
      order by share, acc nulls first, pos
      limit 3) w;

    select greatest(
             (select max(l.last_ping_at) from learn.time_log l where l.user_id = p_user and l.activity_id = r.id),
             (select max(x.answered_at) from learn.answers x where r.bank is not null and x.user_id = p_user and x.bank_id = r.bank),
             (select max(a.submitted_at) from learn.attempts a join learn.tests tt on tt.id = a.test_id
              where tt.path_id = r.id and a.user_id = p_user))
      into v_last;

    v_subjects := v_subjects || jsonb_build_object(
      'id', r.id, 'name', r.name, 'subject', r.subject, 'practice', r.bank is not null,
      'week_seconds', (select coalesce(sum(l.seconds), 0) from learn.time_log l
                       where l.user_id = p_user and l.activity_id = r.id and l.day >= v_week),
      'days', v_days,
      'exercises', v_ex,
      'crowns', case when r.bank is not null then v_crowns end,
      'weakest', v_weak,
      'last_active', v_last,
      'test', case when v_card is null then null else jsonb_build_object(
        'date', v_card->'date', 'days_left', v_card->'days_left',
        'readiness', v_card->'readiness',
        'handed_in', v_card->'handed_in',
        'today', (select x from jsonb_array_elements(v_card->'plan') x where x->>'day' = v_today::text),
        'past_days', (select count(*) from jsonb_array_elements(v_card->'plan') x
                      where (x->>'day')::date < v_today and (x->>'day')::date >= learn.day_of(r.assigned_at)),
        'skipped', (select coalesce(jsonb_agg(x order by x->>'day'), '[]'::jsonb)
                    from jsonb_array_elements(v_card->'plan') x
                    where (x->>'day')::date < v_today and (x->>'day')::date >= learn.day_of(r.assigned_at)
                      and not (x->>'done')::boolean)) end);
  end loop;

  return jsonb_build_object(
    'user_id', v_member.user_id, 'email', v_member.email, 'name', v_member.full_name,
    'today', v_today, 'week_start', v_week,
    'tracking_since', (select min(l.day) from learn.time_log l),
    'subjects', v_subjects);
end;
$$;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------

revoke all on function learn.test_card(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.learn_ping(uuid), public.learn_test_card(uuid), public.school_dashboard(uuid)
  from public, anon;
grant execute on function public.learn_ping(uuid), public.learn_test_card(uuid), public.school_dashboard(uuid)
  to authenticated;
