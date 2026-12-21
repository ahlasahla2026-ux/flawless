-- flawless 0038: the student's own snapshot screen (run after 0037).
--
-- A "📋 תמונת מצב" button on a student's home screen opens a screen to go over together (for
-- example with a parent in the evening): per learning path, what they did yesterday (minutes,
-- questions, yesterday's plan step) and today (the plan step and what's done so far), and the next
-- test. It reads the same data as the morning message (0037), now with today's minutes and
-- questions too, through my_snapshot(), which answers only for the signed-in student.
--
-- Safe to run again.

create or replace function public.student_snapshot(p_student uuid)
returns jsonb
language plpgsql
volatile          -- the test card hands in simulations whose time ran out
security definer
set search_path = ''
as $$
declare
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_today date := learn.today();
  v_out jsonb := '[]'::jsonb;
  v_card jsonb;
  v_test jsonb;
  r record;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_student, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_student::text, true);
  for r in
    select a.id, a.name, d.subject, d.bank
    from public.activity_members am
    join public.activities a on a.id = am.activity_id and a.type = 'learning_path'
    join public.learning_path_details d on d.activity_id = a.id
    where am.user_id = p_student and am.role = 'student'
    order by a.name
  loop
    v_test := null;
    if r.bank is not null and exists (select 1 from learn.tests t where t.path_id = r.id) then
      begin
        v_card := learn.test_card(p_student, r.id);
        v_test := jsonb_build_object(
          'date', v_card->'date', 'days_left', v_card->'days_left',
          'today', (select x from jsonb_array_elements(v_card->'plan') x where x->>'day' = v_today::text),
          'yesterday', (select x from jsonb_array_elements(v_card->'plan') x where x->>'day' = (v_today - 1)::text));
      exception when others then
        v_test := null; -- one path that can't be read doesn't stop the message
      end;
    end if;
    v_out := v_out || jsonb_build_object(
      'id', r.id, 'name', r.name, 'subject', r.subject,
      'yesterday_seconds', coalesce((select l.seconds from learn.time_log l
                                     where l.user_id = p_student and l.activity_id = r.id and l.day = v_today - 1), 0),
      'yesterday_answers', (select count(*) from learn.answers x
                            where r.bank is not null and x.user_id = p_student and x.bank_id = r.bank
                              and learn.day_of(x.answered_at) = v_today - 1),
      'today_seconds', coalesce((select l.seconds from learn.time_log l
                                 where l.user_id = p_student and l.activity_id = r.id and l.day = v_today), 0),
      'today_answers', (select count(*) from learn.answers x
                        where r.bank is not null and x.user_id = p_student and x.bank_id = r.bank
                          and learn.day_of(x.answered_at) = v_today),
      'test', v_test);
  end loop;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  return jsonb_build_object('today', v_today,
    'name', (select m.full_name from public.members m where m.user_id = p_student),
    'email', (select m.email from public.members m where m.user_id = p_student),
    'subjects', v_out);
end;
$$;

-- The signed-in student's own snapshot (the screen behind the button). Nobody else's.
create or replace function public.my_snapshot()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (select 1 from public.snapshot_students() s where s.user_id = auth.uid()) then
    raise exception 'only a student on a learning path has a snapshot' using errcode = '42501';
  end if;
  return public.student_snapshot(auth.uid());
end;
$$;

revoke execute on function public.student_snapshot(uuid), public.my_snapshot() from public, anon, authenticated;
grant execute on function public.student_snapshot(uuid) to service_role;
grant execute on function public.my_snapshot() to authenticated, service_role;
