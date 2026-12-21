-- flawless 0039: the Parent tab says what each child did yesterday (run after 0038). Safe to run again.
--
-- The children mostly study in the evening, so a parent looking in the morning sees an empty
-- "today". Now every learning path in school_dashboard also carries "yesterday":
--   * closed questions solved: multiple-choice practice answers, plus the questions of tests handed in
--     that day (and how many of them were right);
--   * open questions solved: written answers whose check came back that day (and their average grade);
--   * time: minutes on that path's learning screens that day (learn.time_log, from 0011).
-- Days are Israel days, as everywhere in learn. school_dashboard is 0020's, with one field added.

create or replace function learn.day_summary(p_user uuid, p_path uuid, p_bank text, p_day date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with closed as (
    select x.correct
    from learn.answers x
    where p_bank is not null and x.user_id = p_user and x.bank_id = p_bank
      and learn.day_of(x.answered_at) = p_day
    union all
    select learn.is_right(p_bank, q->>'key', a.answers -> (q->>'key'))
    from learn.attempts a
    join learn.tests tt on tt.id = a.test_id and tt.path_id = p_path
    cross join jsonb_array_elements(a.questions) q
    where p_bank is not null and a.user_id = p_user and a.submitted_at is not null
      and learn.day_of(a.submitted_at) = p_day),
  open_q as (
    select w.grade
    from learn.written_work w
    join learn.tests tt on tt.id = w.test_id and tt.path_id = p_path
    where w.user_id = p_user and w.state = 'checked' and w.checked_at is not null
      and learn.day_of(w.checked_at) = p_day)
  select jsonb_build_object(
    'day', p_day,
    'seconds', coalesce((select l.seconds from learn.time_log l
                         where l.user_id = p_user and l.activity_id = p_path and l.day = p_day), 0),
    'closed', (select count(*) from closed),
    'closed_right', (select count(*) from closed where correct),
    'open', (select count(*) from open_q),
    'open_grade', (select round(avg(grade))::int from open_q where grade is not null));
$$;

revoke all on function learn.day_summary(uuid, uuid, text, date) from public, anon, authenticated;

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
  -- an admin sees everyone; a parent on a learning path sees the students on it
  if not (public.is_admin() or public.is_parent_of(p_user)) then
    raise exception 'only an admin or a parent on their learning path can do this' using errcode = '42501';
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
    where am.user_id = p_user and am.role = 'student'
      and (public.is_admin()
           or exists (select 1 from public.activity_members pm
                      where pm.activity_id = a.id and pm.user_id = auth.uid() and pm.role = 'parent'))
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
      'yesterday', learn.day_summary(p_user, r.id, r.bank, v_today - 1),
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

