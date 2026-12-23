-- flawless 0054: the day's task ends with a short test on that day's material (run after 0053).
-- Additive, safe to run again.
--
-- A child who does only the day's task should be fully prepared, so a plan day can now ask for a short
-- practice test on that day's lessons: {"day": ..., "kind": "daily", "lessons": [...], "rounds": 3, "quiz": 8}.
--
--   * learn.attempts.mode 'day': that short test. learn_start_test(path, 'day') draws `quiz` questions
--     (8 when the day doesn't say) from the day's lessons; an open one is picked up again the same day.
--   * learn.test_card: a daily row with a quiz says so in its title, gives quiz / quiz_done, and is done
--     only when the rounds, the written question and the short test are all done.
--   * learn.readiness: a day's short test moves readiness like a chosen-skills test (0.15), since it
--     covers one day's lessons, not the whole test.
--   * learn.attempt_view: its title, "מבחן קצר על החומר של היום".

alter table learn.attempts drop constraint if exists attempts_mode_check;
alter table learn.attempts add constraint attempts_mode_check
  check (mode = any (array['balanced', 'focus', 'manual', 'simulation', 'day']));

create or replace function learn.attempt_view(a learn.attempts, p_bank text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'mode', a.mode,
    'title', case a.mode when 'simulation' then 'מבחן סימולציה' when 'focus' then 'מבחן תרגול ממוקד'
                         when 'manual' then 'מבחן תרגול בבחירה' when 'day' then 'מבחן קצר על החומר של היום'
                         else 'מבחן תרגול מאוזן' end,
    'due_at', a.due_at, 'started_at', a.started_at, 'submitted', a.submitted_at is not null,
    'answers', a.answers,
    'questions', (select coalesce(jsonb_agg(learn.serve(q) order by x.i), '[]'::jsonb)
                  from jsonb_array_elements(a.questions) with ordinality x(v, i)
                  join learn.questions q on q.bank_id = p_bank and q.key = x.v->>'key'));
$$;

create or replace function learn.readiness(p_user uuid, p_test learn.tests, p_bank text, p_except bigint default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
    v_gain := case r.mode when 'simulation' then 0.6 when 'manual' then 0.15 when 'day' then 0.15 else 0.3 end;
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

create or replace function public.learn_start_test(p_path uuid, p_mode text, p_skills text[] default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_skills text[];
  v_n int;
  v_item jsonb;
  v_drawn jsonb;
  a learn.attempts;
begin
  if t.id is null then
    raise exception 'no test is set for this path yet';
  end if;
  if p_mode not in ('balanced', 'focus', 'manual', 'simulation', 'day') then
    raise exception 'unknown kind of test';
  end if;
  perform learn.settle(v_uid, t.id);
  if p_mode <> 'manual' then
    select * into a from learn.attempts
    where user_id = v_uid and test_id = t.id and mode = p_mode and submitted_at is null
      and (p_mode <> 'day' or learn.day_of(started_at) = learn.today())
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
  elsif p_mode = 'day' then
    -- today's lessons (all the test's lessons when the day names none), quiz questions or 8
    v_item := learn.plan_item(t, learn.today());
    select array_agg(c.skill_id) into v_skills
    from learn.covered(t, v_bank) c where c.lesson_id = any (learn.day_lessons(t, v_item));
    v_n := greatest(3, least(20, coalesce((v_item->>'quiz')::int, 8)));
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

create or replace function learn.test_card(p_user uuid, p_path uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := p_user;
  v_today date := learn.today();
  v_start date;
  d date;
  v_item jsonb;
  v_kind text;
  v_lessons text[];
  v_focus text;
  v_rows jsonb := '[]'::jsonb;
  v_pool int;
  v_left int;
  v_lesson jsonb;
  v_need int;
  v_answers int;
  v_work learn.written_work;
  v_needed boolean;
  v_done boolean;
  v_quiz int;
  v_quiz_done boolean;
  v_open learn.attempts;
begin
  if t.id is null then
    return null;
  end if;
  perform learn.settle(v_uid, t.id);

  -- the daily practice's lesson: of today's lessons, the one with the smallest share of crowns
  v_lessons := learn.day_lessons(t, learn.plan_item(t, v_today));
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
  where l.bank_id = v_bank and l.id = any (v_lessons)
  order by m.share, array_position(v_lessons, l.id)
  limit 1;

  select count(*) into v_pool from learn.written_pool(t, v_bank);
  v_left := v_pool - (select count(*) from learn.written_work w
                      where w.user_id = v_uid and w.test_id = t.id and w.day is not null);

  v_start := least(v_today, learn.day_of(t.created_at),
                   (select min((i->>'day')::date) from jsonb_array_elements(t.plan) i));
  d := v_start;
  while d < t.test_date loop
    v_item := learn.plan_item(t, d);
    v_kind := v_item->>'kind';
    if v_kind = 'rest' then  -- a day off: no row, nothing to do (0045)
      d := d + 1;
      continue;
    end if;
    select * into v_work from learn.written_work w where w.user_id = v_uid and w.test_id = t.id and w.day = d;
    if v_kind in ('practice', 'simulation') then
      v_done := exists (select 1 from learn.attempts a
                        where a.user_id = v_uid and a.test_id = t.id and a.kind = v_kind and a.mode <> 'day'
                          and a.submitted_at is not null and learn.day_of(a.submitted_at) = d);
      v_needed := coalesce((v_item->>'written')::boolean, false) and v_pool > 0 and (v_work.id is not null or v_left > 0);
      if v_work.id is null and v_needed then
        v_left := v_left - 1;
      end if;
      v_rows := v_rows || jsonb_build_object('day', d, 'kind', v_kind,
        'title', case v_kind when 'simulation' then 'מבחן סימולציה' else 'מבחן תרגול' end
                 || case when v_needed then ' + שאלה כתובה' else '' end,
        'done', v_done and (not v_needed or coalesce(v_work.state = 'checked', false)),
        'test_done', v_done,
        'written_needed', v_needed,
        'written', case when v_work.id is null then null
                        else jsonb_build_object('id', v_work.id, 'state', v_work.state, 'grade', v_work.grade) end);
    else
      v_lessons := learn.day_lessons(t, v_item);
      v_focus := case when v_item ? 'lessons'
                      then (select string_agg(l.name, ', ' order by array_position(v_lessons, l.id))
                            from learn.lessons l where l.bank_id = v_bank and l.id = any (v_lessons)) end;
      v_need := coalesce((v_item->>'rounds')::int, learn.mission_rounds(t.test_date - d)) * 10;
      select count(*) into v_answers
      from learn.answers a
      join learn.skills s on s.bank_id = a.bank_id and s.id = a.skill_id
      where a.user_id = v_uid and a.bank_id = v_bank and s.lesson_id = any (v_lessons)
        and learn.day_of(a.answered_at) = d;
      v_needed := v_pool > 0 and (v_work.id is not null or v_left > 0);
      if v_work.id is null and v_needed then
        v_left := v_left - 1;
      end if;
      -- the day's short test (0054), when the plan asks for one
      v_quiz := case when jsonb_typeof(v_item->'quiz') = 'number' then greatest(3, least(20, (v_item->>'quiz')::int)) end;
      v_quiz_done := v_quiz is not null and exists (
        select 1 from learn.attempts a
        where a.user_id = v_uid and a.test_id = t.id and a.mode = 'day'
          and a.submitted_at is not null and learn.day_of(a.submitted_at) = d);
      v_done := v_answers >= v_need and (not v_needed or coalesce(v_work.state = 'checked', false))
                and (v_quiz is null or v_quiz_done);
      v_rows := v_rows || jsonb_build_object('day', d, 'kind', 'daily',
        'title', case v_need when 10 then 'סבב אחד' else (v_need / 10) || ' סבבים' end
                 || case when v_needed then ' + שאלה כתובה' else '' end
                 || case when v_quiz is not null then ' + מבחן קצר' else '' end,
        'focus', v_focus,
        'lessons', case when v_item ? 'lessons' then to_jsonb(v_lessons) end,
        'done', v_done, 'need', v_need, 'answers', v_answers, 'rounds_ok', v_answers >= v_need,
        'quiz', v_quiz, 'quiz_done', coalesce(v_quiz_done, false),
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
    'questions', t.questions, 'minutes', t.minutes, 'subject', learn.bank_subject(v_bank),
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
