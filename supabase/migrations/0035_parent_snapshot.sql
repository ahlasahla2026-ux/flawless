-- flawless 0035: a morning snapshot of the children for every parent (run after 0034).
--
-- Every morning at 07:00 Israel time (Asia/Jerusalem), each parent gets one Web Push
-- notification: per child, yesterday's minutes and whether yesterday's plan was done, and per
-- learning path the next test, the readiness and today's step. Tapping it opens the Parent tab.
--
-- Who: everyone who is a parent on a learning path that has a student other than themselves
-- (the same people the Parent tab is for), while they are an approved member. Each parent sees
-- only the children and paths the Parent tab shows them: the data is read as that parent.
--
-- How it's sent: by the edge function send-reminders, on the same 5-minute GitHub Actions run
-- and with the same phones and keys as the admin's reminders (0022): the phones where the
-- parent turned reminders on, plus any phone of theirs already getting activity notifications.
-- A parent with no such phone gets nothing (the send is still recorded, with 0 phones).
--
-- At most once a day per parent: the first run between 07:00 and 08:00 claims it in
-- parent_snapshot_sends. A run that is more than an hour late sends nothing that day.
--
-- A parent can also ask for one right away from the Parent tab (to try it on their phone):
-- at most once a minute.
--
-- Additive and safe to run again.

create table if not exists public.parent_snapshot_sends (
  user_id    uuid not null references auth.users (id) on delete cascade,
  local_date date not null,
  claimed_at timestamptz not null default now(),
  phones     int,
  delivered  int,
  primary key (user_id, local_date)
);

create table if not exists public.parent_snapshot_tests (
  user_id uuid primary key references auth.users (id) on delete cascade,
  sent_at timestamptz not null default now()
);

alter table public.parent_snapshot_sends enable row level security;
alter table public.parent_snapshot_tests enable row level security;
revoke all on public.parent_snapshot_sends, public.parent_snapshot_tests from anon, authenticated;
-- The admin can see what went out; nobody else reads these tables.
grant select on public.parent_snapshot_sends to authenticated;
drop policy if exists parent_snapshot_sends_admin_read on public.parent_snapshot_sends;
create policy parent_snapshot_sends_admin_read on public.parent_snapshot_sends for select to authenticated
  using (public.is_admin());

-- The parents: approved members who are a parent on a learning path with a student who isn't them.
create or replace function public.snapshot_parents()
returns table (user_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct pm.user_id
  from public.activity_members pm
  join public.activities a on a.id = pm.activity_id and a.type = 'learning_path'
  join public.activity_members sm on sm.activity_id = pm.activity_id and sm.role = 'student' and sm.user_id <> pm.user_id
  join public.members m on m.user_id = pm.user_id and m.status = 'approved'
  join public.members s on s.user_id = sm.user_id and s.status = 'approved'
  where pm.role = 'parent';
$$;

-- For send-reminders: the parents whose snapshot is due now, each claimed for today.
create or replace function public.parent_snapshots_claim_due(p_now timestamptz default now())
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
  if not (v_sched <= p_now and p_now < v_sched + interval '60 minutes') then
    return;
  end if;
  return query
  insert into public.parent_snapshot_sends (user_id, local_date)
  select p.user_id, v_date from public.snapshot_parents() p
  on conflict do nothing
  returning parent_snapshot_sends.user_id;
end;
$$;

-- For send-reminders: a parent asked for one now. True when they are a parent and their last
-- one asked for this way was more than a minute ago.
create or replace function public.parent_snapshot_claim_test(p_user uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ok uuid;
begin
  if not exists (select 1 from public.snapshot_parents() p where p.user_id = p_user) then
    return false;
  end if;
  insert into public.parent_snapshot_tests (user_id, sent_at) values (p_user, now())
  on conflict (user_id) do update set sent_at = now()
    where public.parent_snapshot_tests.sent_at < now() - interval '1 minute'
  returning user_id into v_ok;
  return v_ok is not null;
end;
$$;

-- What the parent's snapshot says: their children (as the Parent tab lists them, my_students), each
-- with school_dashboard as that parent sees it, plus yesterday's plan step on each path with a test.
-- Read as the parent, for this transaction only, so it shows exactly what their Parent tab shows.
create or replace function public.parent_snapshot(p_parent uuid)
returns jsonb
language plpgsql
volatile          -- school_dashboard hands in simulations whose time ran out
security definer
set search_path = ''
as $$
declare
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_today date := learn.today();
  v_kids jsonb := '[]'::jsonb;
  v_dash jsonb;
  v_subjects jsonb;
  v_card jsonb;
  s jsonb;
  k record;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_parent, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_parent::text, true);
  for k in
    select distinct x->>'user_id' as user_id, x->>'full_name' as full_name, x->>'email' as email
    from jsonb_array_elements(public.my_students()) x
    order by 2, 3
  loop
    begin
      v_dash := public.school_dashboard((k.user_id)::uuid);
      v_subjects := '[]'::jsonb;
      for s in select * from jsonb_array_elements(coalesce(v_dash->'subjects', '[]'::jsonb)) loop
        if s->'test' is not null and s->'test' <> 'null'::jsonb then
          begin
            v_card := learn.test_card((k.user_id)::uuid, (s->>'id')::uuid);
            s := s || jsonb_build_object('yesterday',
              (select x from jsonb_array_elements(v_card->'plan') x where x->>'day' = (v_today - 1)::text));
          exception when others then
            null;
          end;
        end if;
        v_subjects := v_subjects || jsonb_build_array(s);
      end loop;
      v_kids := v_kids || jsonb_build_object('user_id', k.user_id, 'name', k.full_name, 'email', k.email,
        'today', v_dash->'today', 'subjects', v_subjects);
    exception when others then
      null; -- one child who can't be read doesn't stop the others
    end;
  end loop;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  return jsonb_build_object('today', v_today, 'kids', v_kids);
end;
$$;

-- After a send: how many phones and how many took it; drop the phones the push service says are gone.
create or replace function public.parent_snapshot_sent(p_user uuid, p_date date, p_phones int, p_delivered int, p_gone text[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.parent_snapshot_sends set phones = p_phones, delivered = p_delivered
  where user_id = p_user and local_date = p_date;
  delete from public.reminder_subscriptions where endpoint = any (coalesce(p_gone, '{}')) and user_id = p_user;
  delete from public.push_subscriptions where endpoint = any (coalesce(p_gone, '{}')) and user_id = p_user;
$$;

revoke execute on function public.snapshot_parents(), public.parent_snapshots_claim_due(timestamptz),
       public.parent_snapshot_claim_test(uuid), public.parent_snapshot(uuid),
       public.parent_snapshot_sent(uuid, date, int, int, text[])
  from public, anon, authenticated;
grant execute on function public.snapshot_parents(), public.parent_snapshots_claim_due(timestamptz),
      public.parent_snapshot_claim_test(uuid), public.parent_snapshot(uuid),
      public.parent_snapshot_sent(uuid, date, int, int, text[])
  to service_role;
