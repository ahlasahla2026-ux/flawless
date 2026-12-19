-- flawless: what a History-style learning path needs, on top of 0004/0006/0011. Safe to run again.
-- Nothing is dropped; the Math path works exactly as before.
--
--   * learn.skills.notes: a topic's study notes (summary, key terms, dates, people), shown above its practice.
--   * learn.written: kind (explain / describe / example / source), and for source questions the passage
--     and a note on where it's from. The bank's source.subject ("history") picks the AI check's rubric.
--   * Written questions per topic: any written question of a topic can be opened from the topic's screen
--     and answered (typed, or photographed as before), outside the day plan. Such work has no day
--     (learn.written_work.day is null) and doesn't use up the plan's daily questions.
--   * A typed answer is kept with the work (answer_text), so it can be improved and sent again.
--   * A test's plan can name, per day, what to study: {day, kind: "daily", lessons: [...], rounds: n}
--     practises only those lessons (the day's round count and written question come from them), and
--     {day, kind: "simulation"|"practice", written: true} adds a written question to a test day.
--     Plans made by learn_set_test (0006) have none of these and work as before.

alter table learn.skills add column if not exists notes jsonb;
alter table learn.written add column if not exists kind text;
alter table learn.written add column if not exists source text;
alter table learn.written add column if not exists source_note text;
alter table learn.written_work alter column day drop not null;
alter table learn.written_work add column if not exists answer_text text;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function learn.bank_subject(p_bank text)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(b.source->>'subject', 'math') from learn.banks b where b.id = p_bank;
$$;

-- The plan's item for one day ({day, kind, ...}), or null.
create or replace function learn.plan_item(p_test learn.tests, p_day date)
returns jsonb language sql immutable set search_path = '' as $$
  select i from jsonb_array_elements(p_test.plan) i where i->>'day' = p_day::text limit 1;
$$;

-- The lessons a day of the plan practises: the day's own, else all the test's lessons.
create or replace function learn.day_lessons(p_test learn.tests, p_item jsonb)
returns text[] language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_item->'lessons') = 'array' and jsonb_array_length(p_item->'lessons') > 0
              then array(select jsonb_array_elements_text(p_item->'lessons'))
              else p_test.lessons end;
$$;

create or replace function learn.written_view(w learn.written_work)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', w.id, 'day', w.day, 'state', w.state, 'checks', w.checks, 'checks_left', greatest(0, 3 - w.checks),
    'grade', w.grade, 'verdict', w.verdict, 'feedback', w.feedback, 'next_step', w.next_step,
    'solution', case when w.state = 'checked' then w.solution end,
    'answer_text', w.answer_text,
    'key', q.key, 'kind', q.kind, 'source', q.source, 'source_note', q.source_note,
    'subject', learn.bank_subject(q.bank_id),
    'skills', q.skills,
    'question', q.question, 'figure', q.figure, 'book', q.book, 'is_proof', q.is_proof,
    'lesson', (select l.name from learn.lessons l where l.bank_id = q.bank_id and l.id = q.lesson_id))
  from learn.written q where q.bank_id = w.bank_id and q.key = w.written_key;
$$;

revoke all on function learn.bank_subject(text), learn.plan_item(learn.tests, date),
       learn.day_lessons(learn.tests, jsonb), learn.written_view(learn.written_work)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- A skill's screen: as in 0004, plus its notes and how many written questions it has
-- ---------------------------------------------------------------------------

create or replace function public.learn_skill(p_path uuid, p_skill text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_skill learn.skills;
  v_p learn.progress;
  v_round jsonb;
  v_q learn.questions;
begin
  select * into v_skill from learn.skills where bank_id = v_bank and id = p_skill;
  if not found then
    raise exception 'no such skill';
  end if;

  insert into learn.progress (user_id, bank_id, skill_id) values (v_uid, v_bank, p_skill)
  on conflict do nothing;
  select * into v_p from learn.progress
  where user_id = v_uid and bank_id = v_bank and skill_id = p_skill for update;

  if v_p.round_after is null then
    v_p.round_after := coalesce((select max(a.id) from learn.answers a
                                 where a.user_id = v_uid and a.bank_id = v_bank and a.skill_id = p_skill), 0);
    v_p.current_key := null;
  end if;

  v_round := learn.round_view(v_uid, v_bank, p_skill, v_p.round_after);
  if (v_round->>'done')::boolean then
    v_p.current_key := null;
  elsif v_p.current_key is null
        or v_p.current_key in (select r.question_key from learn.round_answers(v_uid, v_bank, p_skill, v_p.round_after) r)
        or v_p.current_key not in (select k.key from learn.practice_keys(v_bank, p_skill) k) then
    v_p.current_key := learn.next_key(v_uid, v_bank, p_skill, v_p.round_after);
  end if;

  update learn.progress set round_after = v_p.round_after, current_key = v_p.current_key, updated_at = now()
  where user_id = v_uid and bank_id = v_bank and skill_id = p_skill;

  select * into v_q from learn.questions where bank_id = v_bank and key = v_p.current_key;

  return jsonb_build_object(
    'skill', jsonb_build_object('id', v_skill.id, 'name', v_skill.name, 'description', v_skill.description,
               'short', v_skill.short, 'notes', v_skill.notes,
               'written', (select count(*) from learn.written w where w.bank_id = v_bank and v_skill.id = any (w.skills)),
               'lesson', (select jsonb_build_object('id', l.id, 'name', l.name, 'number', l.position + 1)
                          from learn.lessons l where l.bank_id = v_bank and l.id = v_skill.lesson_id)),
    'state', learn.skill_state(v_p),
    'run', learn.run(v_uid, v_bank, p_skill),
    'round', v_round,
    'question', case when v_q.key is null then null else learn.serve(v_q) end);
end;
$$;

-- ---------------------------------------------------------------------------
-- Written questions of a topic, outside the day plan
-- ---------------------------------------------------------------------------

-- The topic's written questions, and how the person's own answer to each is doing.
create or replace function public.learn_written_topic(p_path uuid, p_skill text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_bank text := learn.path_bank(p_path);
  t learn.tests := learn.path_test(p_path);
begin
  return jsonb_build_object(
    'can_check', t.id is not null,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'key', w.key, 'kind', w.kind, 'question', w.question, 'has_source', w.source is not null,
               'state', ww.state, 'grade', ww.grade, 'id', ww.id)
             order by (w.kind = 'source'), w.position)
      from learn.written w
      left join lateral (
        select x.id, x.state, x.grade from learn.written_work x
        where x.user_id = auth.uid() and x.test_id = t.id and x.written_key = w.key
        order by (x.state = 'checked') desc, x.grade desc nulls last, x.id desc limit 1) ww on true
      where w.bank_id = v_bank and p_skill = any (w.skills)), '[]'::jsonb));
end;
$$;

-- Open one written question of a topic for answering: the person's own work on it outside the plan
-- (made if there is none). It needs the path's test, which the work belongs to.
create or replace function public.learn_written_open(p_path uuid, p_key text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_bank text := learn.path_bank(p_path);
  t learn.tests := learn.path_test(p_path);
  w learn.written_work;
begin
  if t.id is null then
    raise exception 'אפשר לענות על שאלות כתובות אחרי שקובעים מבחן למסלול';
  end if;
  if not exists (select 1 from learn.written q where q.bank_id = v_bank and q.key = p_key) then
    raise exception 'no such written question';
  end if;
  select * into w from learn.written_work x
  where x.user_id = auth.uid() and x.test_id = t.id and x.written_key = p_key
  order by (x.day is null) desc, x.id desc limit 1;
  if not found then
    insert into learn.written_work (user_id, test_id, day, bank_id, written_key)
    values (auth.uid(), t.id, null, v_bank, p_key)
    returning * into w;
  end if;
  return learn.written_view(w);
end;
$$;

-- ---------------------------------------------------------------------------
-- The day's written question: from the day's lessons first (0006's, otherwise unchanged)
-- ---------------------------------------------------------------------------

create or replace function public.learn_written_day(p_path uuid, p_day date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  w learn.written_work;
  v_key text;
  v_lessons text[];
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
  v_lessons := learn.day_lessons(t, learn.plan_item(t, p_day));
  select p.key into v_key from learn.written_pool(t, v_bank) p
  join learn.written q on q.bank_id = v_bank and q.key = p.key
  where p.key not in (select ww.written_key from learn.written_work ww where ww.user_id = v_uid and ww.test_id = t.id)
  order by (q.lesson_id = any (v_lessons)) desc, p.n limit 1;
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

-- ---------------------------------------------------------------------------
-- The check (Edge Function check-written): the question with its subject and source passage
-- ---------------------------------------------------------------------------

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
                                    'figure', q.figure, 'is_proof', q.is_proof,
                                    'subject', learn.bank_subject(q.bank_id), 'kind', q.kind,
                                    'source', q.source, 'source_note', q.source_note)
          from learn.written q where q.bank_id = w.bank_id and q.key = w.written_key);
end;
$$;

-- As in 0006, and a typed answer (p_result.answer_text) is kept with the work.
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
      answer_text = coalesce(left(p_result->>'answer_text', 6000), answer_text),
      checked_at = case when v_score is null then checked_at else now() end
  where id = p_id and user_id = p_user
  returning * into w;
  return learn.written_view(w);
end;
$$;

-- ---------------------------------------------------------------------------
-- The test card (0011's learn.test_card), with days that name their lessons, rounds and written question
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

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------

revoke all on function learn.test_card(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.learn_written_topic(uuid, text), public.learn_written_open(uuid, text)
  from public, anon;
grant execute on function public.learn_written_topic(uuid, text), public.learn_written_open(uuid, text)
  to authenticated;
