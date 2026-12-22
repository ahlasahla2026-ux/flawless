-- flawless 0048: "Practise me in a conversation" on a learning path (run after 0047).
--
-- The path's chat (path-ask, 0047) gets a tutor mode: Claude asks one question at a time from the
-- path's own material, reads the student's free-text answer, gives feedback and goes on. To ask
-- exam-style questions it now also gets the path's written questions with their model answers
-- (learn.written), as public.path_ask_context's new 'written' list. The edge function sends that
-- list to Claude only in tutor mode; the page never gets it.
--
-- Only public.path_ask_context changes (same arguments, one more key). Nothing else changes, and
-- no one's progress is touched. Safe to run again.

create or replace function public.path_ask_context(p_path uuid, p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'path', jsonb_build_object(
      'name', a.name, 'subject', d.subject,
      'bank_title', (select b.title from learn.banks b where b.id = d.bank)),
    'test', (select jsonb_build_object(
        'date', t.test_date,
        'plan', coalesce((select jsonb_agg(x order by x ->> 'day')
                          from jsonb_array_elements(t.plan) x
                          where (x ->> 'day') >= to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM-DD')),
                         '[]'::jsonb))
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
          where s.bank_id = l.bank_id and s.lesson_id = l.id), '[]'::jsonb))
        order by l.position)
      from learn.lessons l where l.bank_id = d.bank), '[]'::jsonb),
    'written', coalesce((select jsonb_agg(jsonb_build_object(
        'lesson', l.name, 'question', left(w.question, 1500), 'answer', left(w.answer, 2000),
        'source', left(w.source, 1500)) order by l.position, w.position)
      from learn.written w join learn.lessons l on l.bank_id = w.bank_id and l.id = w.lesson_id
      where w.bank_id = d.bank), '[]'::jsonb),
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
