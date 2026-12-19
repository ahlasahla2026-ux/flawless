-- flawless: a role for each person on an activity (run after 0019).
--
-- An activity can look different to each person on it, by their role there. When the admin puts
-- someone on an activity they pick the role. Each type has its own roles, the first one the default:
--   learning_path: student (practises: the path's screens and the "today" home), parent (sees how
--                  the students on that path are doing: the school dashboard, not their own practice)
--   trip:          participant
--   tournament:    follower
-- A new role later is one more entry in activity_roles() and in activities.js.
--
-- Everyone already on an activity gets its type's first role, so every learning-path assignment
-- stays a student's, and nothing anyone sees today changes.
-- Additive and safe to run again.

alter table public.activity_members add column if not exists role text;

create or replace function public.activity_roles(p_type text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_type
    when 'learning_path' then array['student', 'parent']
    when 'trip'          then array['participant']
    when 'tournament'    then array['follower']
    else array['member']
  end;
$$;

update public.activity_members am
set role = (public.activity_roles(a.type))[1]
from public.activities a
where a.id = am.activity_id and am.role is null;

-- No role given: the type's first one. A role the type doesn't have: refused.
create or replace function public.activity_member_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_roles text[] := public.activity_roles((select a.type from public.activities a where a.id = new.activity_id));
begin
  if new.role is null then
    new.role := v_roles[1];
  elsif not (new.role = any (v_roles)) then
    raise exception 'an activity of this kind has no role "%"', new.role using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists activity_members_role on public.activity_members;
create trigger activity_members_role
  before insert or update of role, activity_id on public.activity_members
  for each row execute function public.activity_member_role();

alter table public.activity_members alter column role set not null;

-- ---------------------------------------------------------------------------
-- Parents: who they follow, and that student's school dashboard
-- ---------------------------------------------------------------------------

-- Is the signed-in person a parent on a learning path that p_user is a student on?
create or replace function public.is_parent_of(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_approved_member()
     and exists (select 1
                 from public.activity_members pm
                 join public.activities a on a.id = pm.activity_id and a.type = 'learning_path'
                 join public.activity_members sm on sm.activity_id = pm.activity_id and sm.role = 'student'
                 where pm.user_id = auth.uid() and pm.role = 'parent' and sm.user_id = p_user);
$$;

-- The students on the learning paths where the signed-in person is a parent, one row per student
-- and path: [{ activity_id, activity, user_id, email, full_name, avatar_url }].
create or replace function public.my_students()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'activity_id', a.id, 'activity', a.name,
           'user_id', m.user_id, 'email', m.email, 'full_name', m.full_name, 'avatar_url', m.avatar_url)
         order by coalesce(m.full_name, m.email), a.name), '[]'::jsonb)
  from public.activity_members pm
  join public.activities a on a.id = pm.activity_id and a.type = 'learning_path'
  join public.activity_members sm on sm.activity_id = pm.activity_id and sm.role = 'student'
  join public.members m on m.user_id = sm.user_id and m.status = 'approved'
  where pm.user_id = auth.uid() and pm.role = 'parent' and sm.user_id <> pm.user_id
    and public.is_approved_member();
$$;

-- The school dashboard (0011), now for a parent too, over the paths where p_user is a student
-- (and, for a parent, only the paths they are a parent on).
create or replace function public.school_dashboard(p_user uuid)
returns jsonb
language plpgsql
volatile          -- the test card hands in simulations whose time ran out
security definer
set search_path = ''
as $$
declare
  v_today date := learn.today();
  v_week date;
  v_member public.members;
  r record;
  t learn.tests;
  v_card jsonb;
  v_subjects jsonb := '[]'::jsonb;
  v_days jsonb;
  v_ex jsonb;
  v_weak jsonb;
  v_crowns jsonb;
  v_last timestamptz;
begin
  -- an admin sees everyone; a parent on a learning path sees the students on it
  if not (public.is_admin() or public.is_parent_of(p_user)) then
    raise exception 'only an admin or a parent on their learning path can do this' using errcode = '42501';
  end if;
  select * into v_member from public.members m where m.user_id = p_user;
  if v_member.user_id is null then
    raise exception 'no such person in flawless' using errcode = 'P0002';
  end if;
  v_week := v_today - extract(dow from v_today)::int;   -- Sunday

  for r in
    select a.id, a.name, d.subject, d.bank, am.assigned_at
    from public.activity_members am
    join public.activities a on a.id = am.activity_id and a.type = 'learning_path'
    join public.learning_path_details d on d.activity_id = a.id
    where am.user_id = p_user and am.role = 'student'
      and (public.is_admin()
           or exists (select 1 from public.activity_members pm
                      where pm.activity_id = a.id and pm.user_id = auth.uid() and pm.role = 'parent'))
    order by a.name
  loop
    -- each of the last 7 days: minutes and practice answers
    select jsonb_agg(jsonb_build_object(
             'day', g.day,
             'seconds', coalesce((select l.seconds from learn.time_log l
                                  where l.user_id = p_user and l.activity_id = r.id and l.day = g.day), 0),
             'answers', (select count(*) from learn.answers x
                         where x.user_id = p_user and x.bank_id = r.bank and learn.day_of(x.answered_at) = g.day))
           order by g.day)
      into v_days
    from (select (v_today - i) as day from generate_series(0, 6) i) g;

    -- exercises: practice answers, plus the questions of handed-in tests
    with ex as (
      select learn.day_of(x.answered_at) as day, x.correct
      from learn.answers x
      where r.bank is not null and x.user_id = p_user and x.bank_id = r.bank
      union all
      select learn.day_of(a.submitted_at), learn.is_right(r.bank, q->>'key', a.answers -> (q->>'key'))
      from learn.attempts a
      join learn.tests tt on tt.id = a.test_id and tt.path_id = r.id
      cross join jsonb_array_elements(a.questions) q
      where a.user_id = p_user and a.submitted_at is not null)
    select jsonb_build_object(
             'week', count(*) filter (where day >= v_week),
             'week_right', count(*) filter (where day >= v_week and correct),
             'all', count(*),
             'all_right', count(*) filter (where correct))
      into v_ex
    from ex;

    t := null;
    select * into t from learn.tests tt where tt.path_id = r.id;
    v_card := case when t.id is not null and r.bank is not null then learn.test_card(p_user, r.id) end;

    -- crowns over the test's skills, or the whole bank when there's no test
    select jsonb_build_object('mastered', count(*) filter (where p.mastered_at is not null), 'total', count(*))
      into v_crowns
    from learn.skills s
    left join learn.progress p on p.user_id = p_user and p.bank_id = s.bank_id and p.skill_id = s.id
    where r.bank is not null and s.bank_id = r.bank
      and (t.id is null or s.lesson_id = any (t.lessons));

    -- weakest lessons: the test's lessons (or those practised) not fully crowned,
    -- fewest crowns first, then the lowest share of right answers
    select coalesce(jsonb_agg(w.j order by w.share, w.acc nulls first, w.pos), '[]'::jsonb)
      into v_weak
    from (
      select jsonb_build_object('id', l.id, 'name', l.name, 'skills', st.skills, 'crowned', st.crowned,
                                'answers', st.answers, 'right', st.right_n) as j,
             st.crowned::numeric / greatest(st.skills, 1) as share,
             case when st.answers > 0 then st.right_n::numeric / st.answers end as acc,
             l.position as pos
      from learn.lessons l
      cross join lateral (
        select count(*) as skills,
               count(*) filter (where p.mastered_at is not null) as crowned,
               (select count(*) from learn.answers x join learn.skills s2 on s2.bank_id = x.bank_id and s2.id = x.skill_id
                where x.user_id = p_user and x.bank_id = l.bank_id and s2.lesson_id = l.id) as answers,
               (select count(*) from learn.answers x join learn.skills s2 on s2.bank_id = x.bank_id and s2.id = x.skill_id
                where x.user_id = p_user and x.bank_id = l.bank_id and s2.lesson_id = l.id and x.correct) as right_n
        from learn.skills s
        left join learn.progress p on p.user_id = p_user and p.bank_id = s.bank_id and p.skill_id = s.id
        where s.bank_id = l.bank_id and s.lesson_id = l.id) st
      where r.bank is not null and l.bank_id = r.bank
        and st.crowned < st.skills
        and (case when t.id is not null then l.id = any (t.lessons) else st.answers > 0 end)
      order by share, acc nulls first, pos
      limit 3) w;

    select greatest(
             (select max(l.last_ping_at) from learn.time_log l where l.user_id = p_user and l.activity_id = r.id),
             (select max(x.answered_at) from learn.answers x where r.bank is not null and x.user_id = p_user and x.bank_id = r.bank),
             (select max(a.submitted_at) from learn.attempts a join learn.tests tt on tt.id = a.test_id
              where tt.path_id = r.id and a.user_id = p_user))
      into v_last;

    v_subjects := v_subjects || jsonb_build_object(
      'id', r.id, 'name', r.name, 'subject', r.subject, 'practice', r.bank is not null,
      'week_seconds', (select coalesce(sum(l.seconds), 0) from learn.time_log l
                       where l.user_id = p_user and l.activity_id = r.id and l.day >= v_week),
      'days', v_days,
      'exercises', v_ex,
      'crowns', case when r.bank is not null then v_crowns end,
      'weakest', v_weak,
      'last_active', v_last,
      'test', case when v_card is null then null else jsonb_build_object(
        'date', v_card->'date', 'days_left', v_card->'days_left',
        'readiness', v_card->'readiness',
        'handed_in', v_card->'handed_in',
        'today', (select x from jsonb_array_elements(v_card->'plan') x where x->>'day' = v_today::text),
        'past_days', (select count(*) from jsonb_array_elements(v_card->'plan') x
                      where (x->>'day')::date < v_today and (x->>'day')::date >= learn.day_of(r.assigned_at)),
        'skipped', (select coalesce(jsonb_agg(x order by x->>'day'), '[]'::jsonb)
                    from jsonb_array_elements(v_card->'plan') x
                    where (x->>'day')::date < v_today and (x->>'day')::date >= learn.day_of(r.assigned_at)
                      and not (x->>'done')::boolean)) end);
  end loop;

  return jsonb_build_object(
    'user_id', v_member.user_id, 'email', v_member.email, 'name', v_member.full_name,
    'today', v_today, 'week_start', v_week,
    'tracking_since', (select min(l.day) from learn.time_log l),
    'subjects', v_subjects);
end;
$$;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------

revoke execute on function public.activity_member_role(), public.is_parent_of(uuid), public.my_students(),
       public.school_dashboard(uuid)
  from public, anon;
grant execute on function public.is_parent_of(uuid), public.my_students(), public.school_dashboard(uuid)
  to authenticated;
