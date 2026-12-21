-- flawless 0040: parents hear about every open question (run after 0039). Additive, safe to run again.
--
-- Each time a student's written (open) answer comes back checked, every parent on that learning path
-- gets a phone notification with the grade, for example:
--
--   📝 שאלה פתוחה של ירדן נבדקה
--   History: Nazi Germany 1933–1938 · ציון 85/100
--   היחס ליהודים 1933–1939
--
-- Tapping it opens the Parent tab. It is sent by the edge function check-written right after it stores
-- the check, to the same phones as the morning snapshot (reminder_targets: phones where the parent
-- turned notifications on). A parent with no phone turned on gets nothing.
--
--   * public.written_alert_sends: one row per check sent (a question can be checked up to 3 times; each
--     check is announced once), with how many parents and phones it reached.
--   * public.written_alert(user, work): for the edge function only. Claims the send for the work's latest
--     check and returns what to say and who to tell, or null when there's nothing to send.
--   * public.written_alert_sent(...): records the result and forgets the phones the push service says are gone.

create table if not exists public.written_alert_sends (
  work_id    bigint not null references learn.written_work (id) on delete cascade,
  checks     int not null,
  sent_at    timestamptz not null default now(),
  parents    int,
  phones     int,
  delivered  int,
  primary key (work_id, checks)
);

alter table public.written_alert_sends enable row level security;
revoke all on public.written_alert_sends from anon, authenticated;
-- The admin can see what went out; nobody else reads this table.
grant select on public.written_alert_sends to authenticated;
drop policy if exists written_alert_sends_admin_read on public.written_alert_sends;
create policy written_alert_sends_admin_read on public.written_alert_sends for select to authenticated
  using (public.is_admin());

create or replace function public.written_alert(p_user uuid, p_id bigint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  w learn.written_work;
  v_path uuid;
  v_path_name text;
  v_parents uuid[];
begin
  select * into w from learn.written_work x where x.id = p_id and x.user_id = p_user;
  if w.id is null or w.state <> 'checked' or w.grade is null or w.checks < 1 then
    return null;
  end if;
  select a.id, a.name into v_path, v_path_name
  from learn.tests t join public.activities a on a.id = t.path_id
  where t.id = w.test_id;
  if v_path is null then
    return null;
  end if;
  -- the parents on this path (not the student), while flawless still sends to them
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
    'work_id', w.id, 'checks', w.checks, 'grade', w.grade,
    'student', (select jsonb_build_object('name', m.full_name, 'email', m.email) from public.members m where m.user_id = p_user),
    'path', v_path_name,
    'lesson', (select l.name from learn.written q join learn.lessons l on l.bank_id = q.bank_id and l.id = q.lesson_id
               where q.bank_id = w.bank_id and q.key = w.written_key),
    'parents', to_jsonb(v_parents));
end;
$$;

create or replace function public.written_alert_sent(p_id bigint, p_checks int, p_parents uuid[], p_phones int,
                                                     p_delivered int, p_gone text[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.written_alert_sends set parents = cardinality(p_parents), phones = p_phones, delivered = p_delivered
  where work_id = p_id and checks = p_checks;
  delete from public.reminder_subscriptions
  where endpoint = any (coalesce(p_gone, '{}')) and user_id = any (coalesce(p_parents, '{}'));
  delete from public.push_subscriptions
  where endpoint = any (coalesce(p_gone, '{}')) and user_id = any (coalesce(p_parents, '{}'));
$$;

revoke execute on function public.written_alert(uuid, bigint),
       public.written_alert_sent(bigint, int, uuid[], int, int, text[]) from public, anon, authenticated;
grant execute on function public.written_alert(uuid, bigint),
      public.written_alert_sent(bigint, int, uuid[], int, int, text[]) to service_role;
