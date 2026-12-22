-- flawless 0049: a written (open) answer can be sent for checking 10 times, not 3 (run after 0048).
-- Additive, safe to run again. The user asked for it on 2026-12-22.
--
-- The same functions as 0048 with the limit raised: learn.written_view, learn_written_claim,
-- learn_written_store, written_alert, learn_written_more_tries and learn_written_stuck. A parent's
-- "more tries" now gives 10 more. A photo that can't be read is still free the first 3 times.

-- The page's view of a written answer: as before, with the limit counting the tries a parent gave.
create or replace function learn.written_view(w learn.written_work)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', w.id, 'day', w.day, 'state', w.state, 'checks', w.checks,
    'checks_left', greatest(0, 10 + w.extra_checks - w.checks),
    'tries', 10 + w.extra_checks, 'extra_checks', w.extra_checks,
    'free_unreadable', greatest(0, 3 - w.unreadable),
    'grade', w.grade, 'verdict', w.verdict, 'feedback', w.feedback, 'next_step', w.next_step,
    'solution', case when w.state = 'checked' then w.solution end,
    'answer_text', w.answer_text, 'review', w.review,
    'key', q.key, 'kind', q.kind, 'source', q.source, 'source_note', q.source_note, 'coach', q.coach,
    'subject', learn.bank_subject(q.bank_id),
    'skills', q.skills,
    'question', q.question, 'figure', q.figure, 'book', q.book, 'is_proof', q.is_proof,
    'lesson', (select l.name from learn.lessons l where l.bank_id = q.bank_id and l.id = q.lesson_id))
  from learn.written q where q.bank_id = w.bank_id and q.key = w.written_key;
$$;

-- Taking the work for checking (the edge function only): as in 0015, with the new limit.
create or replace function public.learn_written_claim(p_user uuid, p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  w learn.written_work;
begin
  select * into w from learn.written_work where id = p_id and user_id = p_user for update;
  if not found then
    raise exception 'no such written question';
  end if;
  if w.checks >= 10 + w.extra_checks then
    raise exception 'נגמרו הניסיונות לשאלה הזו. ההורים יכולים לתת עוד ניסיונות.' using errcode = 'P0001';
  end if;
  if w.state = 'checking' and w.claimed_at > now() - interval '2 minutes' then
    raise exception 'הבדיקה כבר רצה' using errcode = 'P0001';
  end if;
  update learn.written_work set state = 'checking', claimed_at = now() where id = p_id;
  return (select jsonb_build_object('question', q.question, 'answer', q.answer, 'steps', q.steps,
                                    'figure', q.figure, 'is_proof', q.is_proof,
                                    'subject', learn.bank_subject(q.bank_id), 'kind', q.kind,
                                    'source', q.source, 'source_note', q.source_note, 'coach', q.coach)
          from learn.written q where q.bank_id = w.bank_id and q.key = w.written_key);
end;
$$;

-- Storing a check (the edge function only): as in 0015, but a photo that couldn't be read is free the
-- first 3 times.
create or replace function public.learn_written_store(p_user uuid, p_id bigint, p_result jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  w learn.written_work;
  v_score int := (p_result->>'score')::int;
  v_unreadable boolean := p_result->>'verdict' = 'unreadable';
begin
  if p_result is null or p_result->>'verdict' is null then
    update learn.written_work set state = case when grade is null then 'ready' else 'checked' end
    where id = p_id and user_id = p_user returning * into w;
    return learn.written_view(w);
  end if;
  update learn.written_work
  set checks = checks + case when v_unreadable and unreadable < 3 then 0 else 1 end,
      unreadable = unreadable + case when v_unreadable then 1 else 0 end,
      state = case when v_score is null then (case when grade is null then 'ready' else 'checked' end) else 'checked' end,
      grade = coalesce(v_score, grade),
      verdict = p_result->>'verdict',
      feedback = p_result->>'feedback',
      next_step = p_result->>'next_step',
      solution = coalesce(p_result->>'solution', solution),
      answer_text = coalesce(left(p_result->>'answer_text', 6000), answer_text),
      review = case when jsonb_typeof(p_result->'review') = 'object' then p_result->'review' else review end,
      checked_at = case when v_score is null then checked_at else now() end
  where id = p_id and user_id = p_user
  returning * into w;
  return learn.written_view(w);
end;
$$;

-- The parents' notification (0040): also when the last try comes back without a grade, and it says
-- whether the tries ran out.
create or replace function public.written_alert(p_user uuid, p_id bigint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  w learn.written_work;
  v_out boolean;
  v_path uuid;
  v_path_name text;
  v_parents uuid[];
begin
  select * into w from learn.written_work x where x.id = p_id and x.user_id = p_user;
  if w.id is null or w.checks < 1 then
    return null;
  end if;
  v_out := w.checks >= 10 + w.extra_checks;
  if not ((w.state = 'checked' and w.grade is not null) or v_out) then
    return null;
  end if;
  select a.id, a.name into v_path, v_path_name
  from learn.tests t join public.activities a on a.id = t.path_id
  where t.id = w.test_id;
  if v_path is null then
    return null;
  end if;
  select coalesce(array_agg(distinct pm.user_id), '{}') into v_parents
  from public.activity_members pm
  where pm.activity_id = v_path and pm.role = 'parent' and pm.user_id <> p_user
    and public.reminder_recipient_ok(pm.user_id)
    and exists (select 1 from public.activity_members sm
                where sm.activity_id = v_path and sm.user_id = p_user and sm.role = 'student');
  if cardinality(v_parents) = 0 then
    return null;
  end if;
  insert into public.written_alert_sends (work_id, checks) values (w.id, w.checks)
  on conflict do nothing;
  if not found then
    return null;   -- this check was already announced
  end if;
  return jsonb_build_object(
    'work_id', w.id, 'checks', w.checks, 'grade', w.grade, 'verdict', w.verdict,
    'limit_reached', v_out, 'tries', 10 + w.extra_checks,
    'student', (select jsonb_build_object('name', m.full_name, 'email', m.email) from public.members m where m.user_id = p_user),
    'path', v_path_name,
    'lesson', (select l.name from learn.written q join learn.lessons l on l.bank_id = q.bank_id and l.id = q.lesson_id
               where q.bank_id = w.bank_id and q.key = w.written_key),
    'parents', to_jsonb(v_parents));
end;
$$;

-- Whether the signed-in person may look after this student's work on this path: a parent on the path
-- (not the student), or the admin.
create or replace function learn.can_give_tries(p_path uuid, p_student uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin()
      or exists (select 1 from public.activity_members pm
                 where pm.activity_id = p_path and pm.user_id = auth.uid() and pm.role = 'parent'
                   and pm.user_id <> p_student);
$$;

-- 10 more tries on a written answer that has none left (a parent on the path, or the admin).
create or replace function public.learn_written_more_tries(p_id bigint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  w learn.written_work;
  v_path uuid;
begin
  select * into w from learn.written_work where id = p_id for update;
  if not found then
    raise exception 'No such written answer';
  end if;
  select t.path_id into v_path from learn.tests t where t.id = w.test_id;
  if v_path is null or not learn.can_give_tries(v_path, w.user_id) then
    raise exception 'Only a parent on this path can give more tries' using errcode = '42501';
  end if;
  if w.checks < 10 + w.extra_checks then
    raise exception 'This answer still has tries left' using errcode = 'P0001';
  end if;
  update learn.written_work
  set extra_checks = extra_checks + 10, extra_by = auth.uid(), extra_at = now()
  where id = p_id
  returning * into w;
  return jsonb_build_object('id', w.id, 'checks_left', greatest(0, 10 + w.extra_checks - w.checks));
end;
$$;

-- The student's written answers with no tries left, newest first (the last 30 days), on the paths
-- where the person asking may give more.
create or replace function public.learn_written_stuck(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', w.id, 'day', w.day, 'path', a.name, 'checks', w.checks, 'grade', w.grade, 'verdict', w.verdict,
           'lesson', (select l.name from learn.lessons l where l.bank_id = q.bank_id and l.id = q.lesson_id),
           'question', left(q.question, 160),
           'last_check', coalesce(w.checked_at, w.claimed_at))
         order by coalesce(w.checked_at, w.claimed_at, w.created_at) desc), '[]'::jsonb)
  from learn.written_work w
  join learn.tests t on t.id = w.test_id
  join public.activities a on a.id = t.path_id
  join learn.written q on q.bank_id = w.bank_id and q.key = w.written_key
  where w.user_id = p_user
    and w.checks >= 10 + w.extra_checks
    and coalesce(w.grade, 0) < 100
    and coalesce(w.checked_at, w.claimed_at, w.created_at) > now() - interval '30 days'
    and exists (select 1 from public.activity_members sm
                where sm.activity_id = a.id and sm.user_id = p_user and sm.role = 'student')
    and learn.can_give_tries(a.id, p_user);
$$;

revoke execute on function learn.can_give_tries(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.learn_written_more_tries(bigint), public.learn_written_stuck(uuid) from public, anon;
grant execute on function public.learn_written_more_tries(bigint), public.learn_written_stuck(uuid) to authenticated;
-- written_alert keeps 0040's grants (service_role only); create or replace leaves them as they were.
