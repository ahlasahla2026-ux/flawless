-- flawless: a coach for written History answers.
--
-- learn.written.coach: the question broken into numbered tasks, each with its command verb, what to do
-- and an opening ("doorway") sentence; a task may ask for a quote from the source or for background
-- knowledge: { "tasks": [ { "v", "t", "lead", "quote"?, "know"? } ] }. Null for Math.
-- learn.written_work.review: what the AI check returned per task and how to improve:
-- { "checklist": [ { "task", "done", "note" } ], "improvements": [ text ] }.
-- Additive: Math's written questions and checks are unchanged.

alter table learn.written add column if not exists coach jsonb;
alter table learn.written_work add column if not exists review jsonb;

create or replace function learn.written_view(w learn.written_work)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', w.id, 'day', w.day, 'state', w.state, 'checks', w.checks, 'checks_left', greatest(0, 3 - w.checks),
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
                                    'source', q.source, 'source_note', q.source_note, 'coach', q.coach)
          from learn.written q where q.bank_id = w.bank_id and q.key = w.written_key);
end;
$$;

-- As in 0013, and the check's per-task review (p_result.review) is kept with the work.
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
      review = case when jsonb_typeof(p_result->'review') = 'object' then p_result->'review' else review end,
      checked_at = case when v_score is null then checked_at else now() end
  where id = p_id and user_id = p_user
  returning * into w;
  return learn.written_view(w);
end;
$$;
