-- A test can leave out parts of its lessons, when the school's topic list
-- changes after the path was set (e.g. "no horizontal shift").
--   skip_skills: whole skills that are not on the test
--   skip_keys:   single questions or written questions that are not on it
-- Readiness, the short tests, simulations, practice tests, the written
-- question of the day and the daily lesson's skill all leave them out.
-- The skills stay on the path's map, so nothing learned is lost.

alter table learn.tests add column if not exists skip_skills text[] not null default '{}';
alter table learn.tests add column if not exists skip_keys text[] not null default '{}';

create or replace function learn.covered(p_test learn.tests, p_bank text)
returns table (skill_id text, lesson_id text, pos int)
language sql stable security definer set search_path = '' as $$
  select s.id, s.lesson_id, s.position from learn.skills s
  where s.bank_id = p_bank and s.lesson_id = any (p_test.lessons)
    and not (s.id = any (p_test.skip_skills))
    and exists (select 1 from learn.questions q
                where q.bank_id = s.bank_id and q.skill_id = s.id
                  and not (q.key = any (p_test.skip_keys)))
  order by s.position;
$$;

create or replace function learn.written_pool(p_test learn.tests, p_bank text)
returns table (key text, n int)
language sql stable security definer set search_path = '' as $$
  select w.key, (row_number() over (order by w.position, array_position(p_test.lessons, w.lesson_id)))::int
  from learn.written w
  where w.bank_id = p_bank and w.lesson_id = any (p_test.lessons)
    and not (w.key = any (p_test.skip_keys))
    and not (w.skills && p_test.skip_skills);
$$;

create or replace function learn.draw(p_user uuid, p_test bigint, p_bank text, p_skills text[], p_n int, p_hard numeric)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
  v_skip_skills text[];
  v_skip_keys text[];
begin
  select coalesce(t.skip_skills, '{}'), coalesce(t.skip_keys, '{}') into v_skip_skills, v_skip_keys
  from learn.tests t where t.id = p_test;
  v_skip_skills := coalesce(v_skip_skills, '{}');
  v_skip_keys := coalesce(v_skip_keys, '{}');
  select array_agg(s order by random()) into v_order from unnest(p_skills) s
  where not (s = any (v_skip_skills));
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
          and not (q.key = any (v_skip_keys))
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

-- the daily lesson's skill never points at a skill that is off the test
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
           where s.bank_id = l.bank_id and s.lesson_id = l.id and not (s.id = any (t.skip_skills))
           order by (p.mastered_at is not null), s.position limit 1))
    into v_lesson
  from learn.lessons l
  left join lateral (
    select count(*) filter (where p.mastered_at is not null)::numeric / greatest(count(*), 1) as share
    from learn.skills s
    left join learn.progress p on p.user_id = v_uid and p.bank_id = s.bank_id and p.skill_id = s.id
    where s.bank_id = l.bank_id and s.lesson_id = l.id and not (s.id = any (t.skip_skills))) m on true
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
