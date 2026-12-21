-- flawless 0037: an encouraging morning message for each student (run after 0036).
--
-- Every morning, with the same run as the parents' snapshot (0035, first run between 07:00 and
-- 10:00 Israel time), each student on a learning path gets one Web Push notification about their
-- own paths only: praise for yesterday's practice, today's step as a small goal, and a word of
-- encouragement for the next test. No readiness numbers. Tapping it opens their home screen.
--
-- Same phones as reminders (reminder_subscriptions + push_subscriptions); a student turns them on
-- with the card on their home screen, which can also send one right away (at most once a minute).
--
-- Additive and safe to run again.

create table if not exists public.student_snapshot_sends (
  user_id    uuid not null references auth.users (id) on delete cascade,
  local_date date not null,
  claimed_at timestamptz not null default now(),
  phones     int,
  delivered  int,
  primary key (user_id, local_date)
);

create table if not exists public.student_snapshot_tests (
  user_id uuid primary key references auth.users (id) on delete cascade,
  sent_at timestamptz not null default now()
);

alter table public.student_snapshot_sends enable row level security;
alter table public.student_snapshot_tests enable row level security;
revoke all on public.student_snapshot_sends, public.student_snapshot_tests from anon, authenticated;
grant select on public.student_snapshot_sends to authenticated;
drop policy if exists student_snapshot_sends_admin_read on public.student_snapshot_sends;
create policy student_snapshot_sends_admin_read on public.student_snapshot_sends for select to authenticated
  using (public.is_admin());

-- The students: approved members who are a student on a learning path.
create or replace function public.snapshot_students()
returns table (user_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct am.user_id
  from public.activity_members am
  join public.activities a on a.id = am.activity_id and a.type = 'learning_path'
  join public.members m on m.user_id = am.user_id and m.status = 'approved'
  where am.role = 'student';
$$;

-- For send-reminders: the students whose message is due now, each claimed for today.
create or replace function public.student_snapshots_claim_due(p_now timestamptz default now())
returns table (user_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_local timestamp := p_now at time zone 'Asia/Jerusalem';
  v_date date := v_local::date;
  v_sched timestamptz := (v_date + time '07:00') at time zone 'Asia/Jerusalem';
begin
  if not (v_sched <= p_now and p_now < v_sched + interval '3 hours') then
    return;
  end if;
  return query
  insert into public.student_snapshot_sends (user_id, local_date)
  select s.user_id, v_date from public.snapshot_students() s
  on conflict do nothing
  returning student_snapshot_sends.user_id;
end;
$$;

-- For send-reminders: a student asked for one now. True when they are a student and their last
-- one asked for this way was more than a minute ago.
create or replace function public.student_snapshot_claim_test(p_user uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ok uuid;
begin
  if not exists (select 1 from public.snapshot_students() s where s.user_id = p_user) then
    return false;
  end if;
  insert into public.student_snapshot_tests (user_id, sent_at) values (p_user, now())
  on conflict (user_id) do update set sent_at = now()
    where public.student_snapshot_tests.sent_at < now() - interval '1 minute'
  returning user_id into v_ok;
  return v_ok is not null;
end;
$$;

-- What the student's message says: per learning path they are a student on, yesterday's minutes
-- and answers, and from its test card (the one "היום שלי" reads) the test date, today's step and
-- yesterday's step. Read as the student, for this transaction only.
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

-- After a send: how many phones and how many took it; drop the phones the push service says are gone.
create or replace function public.student_snapshot_sent(p_user uuid, p_date date, p_phones int, p_delivered int, p_gone text[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.student_snapshot_sends set phones = p_phones, delivered = p_delivered
  where user_id = p_user and local_date = p_date;
  delete from public.reminder_subscriptions where endpoint = any (coalesce(p_gone, '{}')) and user_id = p_user;
  delete from public.push_subscriptions where endpoint = any (coalesce(p_gone, '{}')) and user_id = p_user;
$$;

revoke execute on function public.snapshot_students(), public.student_snapshots_claim_due(timestamptz),
       public.student_snapshot_claim_test(uuid), public.student_snapshot(uuid),
       public.student_snapshot_sent(uuid, date, int, int, text[])
  from public, anon, authenticated;
grant execute on function public.snapshot_students(), public.student_snapshots_claim_due(timestamptz),
      public.student_snapshot_claim_test(uuid), public.student_snapshot(uuid),
      public.student_snapshot_sent(uuid, date, int, int, text[])
  to service_role;
