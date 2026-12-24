-- 0055 took skills and questions that are off a test (learn.tests.skip_skills,
-- skip_keys) out of the test prep. A student still met them in the rest of the
-- path: the review list, the map, skill practice, a mistake's "practise this"
-- link, a skill's written questions and the tutor chat. This hides them there
-- too, while the test is ahead. Nothing is deleted: answers, crowns and review
-- cards stay, and everything comes back once the test date has passed.

-- what is off an upcoming test of this bank
create or replace function learn.off_test_skills(p_bank text)
returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct s), '{}')
  from learn.tests t
  join public.learning_path_details d on d.activity_id = t.path_id
  cross join lateral unnest(t.skip_skills) s
  where d.bank = p_bank and t.test_date >= learn.today();
$$;

create or replace function learn.off_test_keys(p_bank text)
returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct k), '{}')
  from learn.tests t
  join public.learning_path_details d on d.activity_id = t.path_id
  cross join lateral unnest(t.skip_keys) k
  where d.bank = p_bank and t.test_date >= learn.today();
$$;

-- skill practice (rounds, next question) never serves an off-test question
create or replace function learn.practice_keys(p_bank text, p_skill text)
returns table (key text, level smallint)
language sql stable security definer set search_path = '' as $$
  select q.key, q.level from learn.questions q
  where q.bank_id = p_bank and q.skill_id = p_skill
    and not (q.key = any (learn.off_test_keys(p_bank)))
  order by q.position
  limit 10;
$$;

-- a mistake's "practise this" link never points at an off-test skill
create or replace function learn.mistake(p_bank text, p_id text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', m.id, 'name', m.name, 'tip', m.tip,
           'back', case when m.back = any (learn.off_test_skills(p_bank)) then null else m.back end,
           'back_name', case when m.back = any (learn.off_test_skills(p_bank)) then null else s.name end)
  from learn.mistakes m
  left join learn.skills s on s.bank_id = m.bank_id and s.id = m.back
  where m.bank_id = p_bank and m.id = p_id;
$$;

create or replace function learn.round_view(p_user uuid, p_bank text, p_skill text, p_after bigint)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_total int;
  v_answers jsonb;
  v_done boolean;
  v_missed jsonb;
  v_off text[] := learn.off_test_skills(p_bank);
begin
  select count(*) into v_total from learn.practice_keys(p_bank, p_skill);
  select coalesce(jsonb_agg(r.correct order by r.id), '[]'::jsonb) into v_answers
  from learn.round_answers(p_user, p_bank, p_skill, p_after) r;
  v_done := v_total > 0 and jsonb_array_length(v_answers) >= v_total;
  if not v_done then
    return jsonb_build_object('total', v_total, 'answered', jsonb_array_length(v_answers),
                              'results', v_answers, 'done', false, 'result', null);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'question', q.question,
           'mistake', case when m.id is null then null else jsonb_build_object('name', m.name, 'tip', m.tip) end,
           'back', case when m.back is null or m.back = p_skill or m.back = any (v_off) then null
                        else jsonb_build_object('id', m.back, 'name', s.name) end)
         order by r.id), '[]'::jsonb)
    into v_missed
  from learn.round_answers(p_user, p_bank, p_skill, p_after) r
  join learn.questions q on q.bank_id = p_bank and q.key = r.question_key
  left join learn.mistakes m on m.bank_id = p_bank and m.id = r.mistake_id
  left join learn.skills s on s.bank_id = p_bank and s.id = m.back
  where not r.correct;
  return jsonb_build_object('total', v_total, 'answered', jsonb_array_length(v_answers), 'results', v_answers,
    'done', true,
    'result', jsonb_build_object('right', (select count(*) from jsonb_array_elements(v_answers) e where e = 'true'::jsonb),
                                 'total', v_total, 'missed', v_missed));
end;
$$;

-- opening an off-test skill says so instead of serving its questions
create or replace function public.learn_skill(p_path uuid, p_skill text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
  if p_skill = any (learn.off_test_skills(v_bank)) then
    raise exception 'הנושא הזה לא נכלל במבחן הקרוב, אז הוא מוסתר עד אחרי המבחן' using errcode = 'P0001';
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
               'written', (select count(*) from learn.written w where w.bank_id = v_bank and v_skill.id = any (w.skills)
                             and not (w.key = any (learn.off_test_keys(v_bank)))
                             and not (w.skills && learn.off_test_skills(v_bank))),
               'lesson', (select jsonb_build_object('id', l.id, 'name', l.name, 'number', l.position + 1)
                          from learn.lessons l where l.bank_id = v_bank and l.id = v_skill.lesson_id)),
    'state', learn.skill_state(v_p),
    'run', learn.run(v_uid, v_bank, p_skill),
    'round', v_round,
    'question', case when v_q.key is null then null else learn.serve(v_q) end);
end;
$$;

-- the review list leaves off-test cards out (they stay saved)
create or replace function public.learn_review(p_path uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  with b as (select learn.path_bank(p_path) as bank_id),
  off as (select learn.off_test_skills(b.bank_id) as skills, learn.off_test_keys(b.bank_id) as keys from b),
  items as (
    select r.*, q, s.name as skill_name, s.position as skill_pos, l.id as lesson_id, l.name as lesson_name
    from learn.review r
    join b on b.bank_id = r.bank_id
    cross join off
    join learn.questions q on q.bank_id = r.bank_id and q.key = r.question_key
    join learn.skills s on s.bank_id = r.bank_id and s.id = r.skill_id
    join learn.lessons l on l.bank_id = s.bank_id and l.id = s.lesson_id
    where r.user_id = auth.uid()
      and not (r.skill_id = any (off.skills)) and not (r.question_key = any (off.keys))
  ),
  groups as (
    select skill_id, skill_name, skill_pos, lesson_id, lesson_name,
           jsonb_agg(learn.serve(q) order by added_at) as cards
    from items group by skill_id, skill_name, skill_pos, lesson_id, lesson_name
  )
  select jsonb_build_object(
    'count', (select count(*) from items),
    'groups', coalesce((select jsonb_agg(jsonb_build_object(
                 'skill', jsonb_build_object('id', skill_id, 'name', skill_name),
                 'lesson', jsonb_build_object('id', lesson_id, 'name', lesson_name),
                 'cards', cards) order by skill_pos) from groups), '[]'::jsonb));
$$;

create or replace function public.learn_review_answer(p_path uuid, p_key text, p_choice integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_q learn.questions;
  v_picked jsonb;
  v_correct boolean;
  v_mistake_id text;
begin
  if not exists (select 1 from learn.review
                 where user_id = v_uid and bank_id = v_bank and question_key = p_key) then
    raise exception 'this question is no longer on your review list' using errcode = 'P0001';
  end if;
  select * into v_q from learn.questions where bank_id = v_bank and key = p_key;
  if not found or p_choice is null or p_choice < 0 or p_choice >= jsonb_array_length(v_q.choices) then
    raise exception 'not a valid answer';
  end if;
  v_picked := v_q.choices -> p_choice;
  v_correct := coalesce((v_picked->>'correct')::boolean, false);
  v_mistake_id := case when v_correct then null else v_picked->>'mistake' end;
  if v_correct then
    delete from learn.review where user_id = v_uid and bank_id = v_bank and question_key = p_key;
  end if;
  return jsonb_build_object(
    'correct', v_correct,
    'mistake', case when v_mistake_id is null then null else learn.mistake(v_bank, v_mistake_id) end,
    'count', (select count(*) from learn.review r where r.user_id = v_uid and r.bank_id = v_bank
                and not (r.skill_id = any (learn.off_test_skills(v_bank)))
                and not (r.question_key = any (learn.off_test_keys(v_bank)))));
end;
$$;

-- the map hides off-test skills, from the lessons, the counts, "continue" and the review count
create or replace function public.learn_map(p_path uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_off text[] := learn.off_test_skills(v_bank);
  v_off_keys text[] := learn.off_test_keys(v_bank);
  v_lessons jsonb;
  v_next jsonb;
begin
  with st as (
    select s.bank_id, s.id, s.lesson_id, s.position, s.name, s.short,
           case when p.mastered_at is not null then 'mastered'
                when p.started_at is not null then 'learning' else 'not_started' end as state
    from learn.skills s
    left join learn.progress p on p.user_id = v_uid and p.bank_id = s.bank_id and p.skill_id = s.id
    where s.bank_id = v_bank and not (s.id = any (v_off))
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
  where s.bank_id = v_bank and p.mastered_at is null and not (s.id = any (v_off))
  order by la.last_id desc nulls last, s.position
  limit 1;

  return jsonb_build_object(
    'path', (select jsonb_build_object('id', a.id, 'name', a.name, 'subject', d.subject)
             from public.activities a
             join public.learning_path_details d on d.activity_id = a.id
             where a.id = p_path),
    'lessons', coalesce(v_lessons, '[]'::jsonb),
    'crowns', (select count(*) from learn.progress p
               where p.user_id = v_uid and p.bank_id = v_bank and p.mastered_at is not null
                 and not (p.skill_id = any (v_off))),
    'skills', (select count(*) from learn.skills s where s.bank_id = v_bank and not (s.id = any (v_off))),
    'review_count', (select count(*) from learn.review r
                     join learn.questions q on q.bank_id = r.bank_id and q.key = r.question_key
                     where r.user_id = v_uid and r.bank_id = v_bank
                       and not (r.skill_id = any (v_off)) and not (r.question_key = any (v_off_keys))),
    'next', v_next);
end;
$$;

-- a skill's written questions leave out the off-test ones
create or replace function public.learn_written_topic(p_path uuid, p_skill text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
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
      where w.bank_id = v_bank and p_skill = any (w.skills)
        and not (w.key = any (learn.off_test_keys(v_bank)))
        and not (w.skills && learn.off_test_skills(v_bank))), '[]'::jsonb));
end;
$$;

create or replace function public.learn_written_open(p_path uuid, p_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
  if p_key = any (learn.off_test_keys(v_bank))
     or exists (select 1 from learn.written q where q.bank_id = v_bank and q.key = p_key
                  and q.skills && learn.off_test_skills(v_bank)) then
    raise exception 'השאלה הזאת לא נכללת במבחן הקרוב' using errcode = 'P0001';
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

-- the tutor chat gets only what is on the test, and the names of what is not
create or replace function public.path_ask_context(p_path uuid, p_user uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'path', jsonb_build_object(
      'name', a.name, 'subject', d.subject,
      'bank_title', (select b.title from learn.banks b where b.id = d.bank)),
    'test', (select jsonb_build_object(
        'date', t.test_date,
        'plan', coalesce((select jsonb_agg(x order by x ->> 'day')
                          from jsonb_array_elements(t.plan) x
                          where (x ->> 'day') >= to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM-DD')),
                         '[]'::jsonb),
        'not_on_test', (select coalesce(jsonb_agg(s.name order by s.position), '[]'::jsonb)
                        from learn.skills s
                        where s.bank_id = d.bank and s.id = any (learn.off_test_skills(d.bank))))
      from learn.tests t where t.path_id = a.id),
    'lessons', coalesce((select jsonb_agg(jsonb_build_object(
        'name', l.name, 'when', l.when_label,
        'topics', coalesce((select jsonb_agg(jsonb_build_object(
            'id', s.id, 'name', s.name, 'short', s.short, 'notes', s.notes,
            'state', case when p.mastered_at is not null then 'mastered'
                          when p.started_at is not null then 'learning' else 'not_started' end)
            order by s.position)
          from learn.skills s
          left join learn.progress p on p.user_id = p_user and p.bank_id = s.bank_id and p.skill_id = s.id
          where s.bank_id = l.bank_id and s.lesson_id = l.id
            and not (s.id = any (learn.off_test_skills(d.bank)))), '[]'::jsonb))
        order by l.position)
      from learn.lessons l where l.bank_id = d.bank), '[]'::jsonb),
    'written', coalesce((select jsonb_agg(jsonb_build_object(
        'lesson', l.name, 'question', left(w.question, 1500), 'answer', left(w.answer, 2000),
        'source', left(w.source, 1500)) order by l.position, w.position)
      from learn.written w join learn.lessons l on l.bank_id = w.bank_id and l.id = w.lesson_id
      where w.bank_id = d.bank
        and not (w.key = any (learn.off_test_keys(d.bank)))
        and not (w.skills && learn.off_test_skills(d.bank))), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object(
        'id', f.id, 'path', f.path, 'name', f.name, 'mime', f.mime, 'size', f.size,
        'text', t.text, 'has_text', t.file_id is not null) order by f.created_at)
      from public.path_files f
      left join public.path_file_text t on t.file_id = f.id
      where f.activity_id = a.id), '[]'::jsonb))
  from public.activities a
  join public.learning_path_details d on d.activity_id = a.id
  where a.id = p_path and a.type = 'learning_path';
$$;
