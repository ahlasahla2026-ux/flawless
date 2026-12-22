-- flawless: rest days in a test's day plan.
-- A plan item {"day": ..., "kind": "rest"} is a day off: the test card shows no row for it, so the day has no
-- rounds, no written question and no reminder, and the Parent tab doesn't count it as a missed day. Days that
-- the plan doesn't name stay daily practice, as before, so no existing path changes.
-- learn.test_card is 0013's, with only the rest-day check added. Safe to run again.

create or replace function learn.test_card(p_user uuid, p_path uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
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
                        where a.user_id = v_uid and a.test_id = t.id and a.kind = v_kind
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
      v_done := v_answers >= v_need and (not v_needed or coalesce(v_work.state = 'checked', false));
      v_rows := v_rows || jsonb_build_object('day', d, 'kind', 'daily',
        'title', case v_need when 10 then 'סבב אחד' else (v_need / 10) || ' סבבים' end
                 || case when v_needed then ' + שאלה כתובה' else '' end,
        'focus', v_focus,
        'lessons', case when v_item ? 'lessons' then to_jsonb(v_lessons) end,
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

revoke all on function learn.test_card(uuid, uuid) from public, anon, authenticated;
