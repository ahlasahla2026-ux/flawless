-- flawless 0057: "not on the test" (🚩). A student who meets a question on material that isn't on the
-- coming test can mark it. The question leaves the path at once, through the test's skip_keys (0055,
-- 0056): it is replaced in practice, taken off the review list, and in an open test it leaves the test
-- and its grade. Marking is not a mistake. The parents get a notification (edge function flag-alert)
-- and see the marked questions on the Parent tab, where one tap puts a question back, so marking can't
-- quietly become a way to skip hard questions. A student can mark up to 10 questions a day.
--
--   learn.flags                       one row per marked question
--   public.learn_flag_off_test(path, key, attempt)   the student marks a question
--   public.learn_flag_alert(flag, user)             who to tell and what (edge function only)
--   public.learn_flags(student)                     the marked questions, for the Parent tab
--   public.learn_flag_put_back(flag)                a parent puts a question back
--
-- Safe to run again.

create table if not exists learn.flags (
  id           bigserial primary key,
  user_id      uuid not null,
  test_id      bigint not null references learn.tests (id) on delete cascade,
  bank_id      text not null,
  question_key text not null,
  skill_id     text,
  place        text not null default 'practice' check (place in ('practice', 'review', 'test')),
  created_at   timestamptz not null default now(),
  alerted_at   timestamptz,
  put_back_at  timestamptz,
  put_back_by  uuid
);
create index if not exists flags_test_idx on learn.flags (test_id, created_at desc);
alter table learn.flags enable row level security;
revoke all on learn.flags from anon, authenticated;

create or replace function public.learn_flag_off_test(p_path uuid, p_key text, p_attempt bigint default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_bank text := learn.path_bank(p_path);
  t learn.tests := learn.path_test(p_path);
  v_uid uuid := auth.uid();
  v_q learn.questions;
  a learn.attempts;
  v_place text := 'practice';
  v_id bigint;
begin
  if t.id is null or t.test_date < learn.today() then
    raise exception 'אפשר לסמן שאלה כשיש מבחן קרוב במסלול' using errcode = 'P0001';
  end if;
  select * into v_q from learn.questions where bank_id = v_bank and key = p_key;
  if not found then
    raise exception 'no such question';
  end if;
  if (select count(*) from learn.flags f where f.user_id = v_uid and f.test_id = t.id
        and f.created_at > now() - interval '24 hours') >= 10 then
    raise exception 'סימנת כבר 10 שאלות היום. אפשר לספר להורים על השאר' using errcode = 'P0001';
  end if;

  if p_attempt is not null then
    select * into a from learn.attempts
    where id = p_attempt and user_id = v_uid and test_id = t.id for update;
    if not found or a.submitted_at is not null then
      raise exception 'המבחן הזה כבר הוגש' using errcode = 'P0001';
    end if;
    if jsonb_array_length(a.questions) <= 1 then
      raise exception 'זו השאלה האחרונה במבחן, אפשר פשוט להגיש' using errcode = 'P0001';
    end if;
    update learn.attempts
    set questions = (select jsonb_agg(x order by n) from jsonb_array_elements(a.questions) with ordinality e(x, n)
                     where x->>'key' <> p_key),
        answers = answers - p_key
    where id = a.id;
    v_place := 'test';
  elsif exists (select 1 from learn.review r where r.user_id = v_uid and r.bank_id = v_bank and r.question_key = p_key) then
    v_place := 'review';
  end if;

  delete from learn.review where user_id = v_uid and bank_id = v_bank and question_key = p_key;

  if not (p_key = any (t.skip_keys)) then
    update learn.tests set skip_keys = array_append(skip_keys, p_key) where id = t.id;
  end if;

  select f.id into v_id from learn.flags f
  where f.user_id = v_uid and f.test_id = t.id and f.question_key = p_key and f.put_back_at is null;
  if v_id is null then
    insert into learn.flags (user_id, test_id, bank_id, question_key, skill_id, place)
    values (v_uid, t.id, v_bank, p_key, v_q.skill_id, v_place)
    returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id, 'place', v_place);
end;
$$;

-- For the edge function flag-alert: the parents on the path and the words for their notification. Once
-- per flag, and only for the student who marked it.
create or replace function public.learn_flag_alert(p_id bigint, p_user uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  f learn.flags;
  v_path uuid;
  v_parents uuid[];
begin
  update learn.flags set alerted_at = now()
  where id = p_id and user_id = p_user and alerted_at is null
  returning * into f;
  if f.id is null then
    return null;
  end if;
  select t.path_id into v_path from learn.tests t where t.id = f.test_id;
  select coalesce(array_agg(distinct pm.user_id), '{}') into v_parents
  from public.activity_members pm
  where pm.activity_id = v_path and pm.role = 'parent' and pm.user_id <> f.user_id
    and public.reminder_recipient_ok(pm.user_id);
  return jsonb_build_object(
    'flag_id', f.id, 'path_id', v_path,
    'student', (select jsonb_build_object('name', m.full_name, 'email', m.email) from public.members m where m.user_id = f.user_id),
    'path', (select a.name from public.activities a where a.id = v_path),
    'question', (select left(q.question, 140) from learn.questions q where q.bank_id = f.bank_id and q.key = f.question_key),
    'parents', to_jsonb(v_parents));
end;
$$;

-- The student's marked questions on the paths where the person asking is a parent (the last 14 days).
create or replace function public.learn_flags(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', f.id, 'path', a.name, 'place', f.place, 'created_at', f.created_at,
           'put_back_at', f.put_back_at,
           'skill', (select s.name from learn.skills s where s.bank_id = f.bank_id and s.id = f.skill_id),
           'question', left(q.question, 200))
         order by f.created_at desc), '[]'::jsonb)
  from learn.flags f
  join learn.tests t on t.id = f.test_id
  join public.activities a on a.id = t.path_id
  join learn.questions q on q.bank_id = f.bank_id and q.key = f.question_key
  where f.user_id = p_user
    and f.created_at > now() - interval '14 days'
    and learn.can_give_tries(a.id, p_user);
$$;

-- A parent puts a marked question back: it returns to practice and tests.
create or replace function public.learn_flag_put_back(p_id bigint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  f learn.flags;
  v_path uuid;
begin
  select * into f from learn.flags where id = p_id for update;
  if not found then
    raise exception 'No such marked question';
  end if;
  select t.path_id into v_path from learn.tests t where t.id = f.test_id;
  if v_path is null or not learn.can_give_tries(v_path, f.user_id) then
    raise exception 'Only a parent on this path can put a question back' using errcode = '42501';
  end if;
  if f.put_back_at is null then
    update learn.flags set put_back_at = now(), put_back_by = auth.uid() where id = p_id;
    update learn.tests set skip_keys = array_remove(skip_keys, f.question_key) where id = f.test_id;
  end if;
  return jsonb_build_object('id', f.id, 'put_back', true);
end;
$$;

revoke execute on function public.learn_flag_off_test(uuid, text, bigint), public.learn_flags(uuid),
  public.learn_flag_put_back(bigint) from public, anon;
grant execute on function public.learn_flag_off_test(uuid, text, bigint), public.learn_flags(uuid),
  public.learn_flag_put_back(bigint) to authenticated;
revoke execute on function public.learn_flag_alert(bigint, uuid) from public, anon, authenticated;
grant execute on function public.learn_flag_alert(bigint, uuid) to service_role;
