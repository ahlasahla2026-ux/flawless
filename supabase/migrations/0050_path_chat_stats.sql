-- flawless 0050: how the students use the path chat and "practise me in a conversation", for the
-- Parent tab (run after 0049).
--
-- What it adds (nothing that exists changes; the chat's words are still never kept):
--   * public.path_ask_usage gets three columns, filled by the edge function path-ask after each
--     answer: mode ('ask' or 'tutor'), verdict (in a practice conversation, how the tutor judged the
--     student's answer in that turn: 'right', 'partly' or 'wrong'; empty when the turn wasn't an
--     answer) and topic_ids (the path's topics the turn was about).
--   * public.path_ask_mark(row, mode, verdict, topics): for the edge function only.
--   * public.path_chat_stats(student): per learning path where the person asking is a parent of that
--     student (or the admin), today and the last 7 days: messages, practice answers and how they went,
--     minutes (time between the first and last message of each sitting, a sitting ending after 15 quiet
--     minutes, plus a minute), the last message's time and the topics practised most.
--
-- "Today" is the day in Asia/Jerusalem. Safe to run again.

alter table public.path_ask_usage
  add column if not exists mode text check (mode in ('ask', 'tutor')),
  add column if not exists verdict text check (verdict in ('right', 'partly', 'wrong')),
  add column if not exists topic_ids text[];

create index if not exists path_ask_usage_user_at on public.path_ask_usage (user_id, asked_at);

create or replace function public.path_ask_mark(p_id bigint, p_mode text, p_verdict text, p_topics text[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.path_ask_usage
     set mode = case when p_mode in ('ask', 'tutor') then p_mode end,
         verdict = case when p_mode = 'tutor' and p_verdict in ('right', 'partly', 'wrong') then p_verdict end,
         topic_ids = (select array_agg(t) from (select unnest(p_topics) t limit 4) x)
   where id = p_id;
$$;

revoke execute on function public.path_ask_mark(bigint, text, text, text[]) from public, anon, authenticated;
grant execute on function public.path_ask_mark(bigint, text, text, text[]) to service_role;

create or replace function public.path_chat_stats(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with paths as (
    select a.id, a.name, d.bank
    from public.activities a
    join public.learning_path_details d on d.activity_id = a.id
    where a.type = 'learning_path'
      and exists (select 1 from public.activity_members sm
                  where sm.activity_id = a.id and sm.user_id = p_user and sm.role = 'student')
      and (public.is_admin()
           or exists (select 1 from public.activity_members pm
                      where pm.activity_id = a.id and pm.user_id = auth.uid() and pm.role = 'parent'
                        and pm.user_id <> p_user))
  ),
  msgs as (
    select u.activity_id, u.asked_at, coalesce(u.mode, 'ask') as mode, u.verdict, u.topic_ids,
           (u.asked_at at time zone 'Asia/Jerusalem')::date as day,
           u.asked_at - lag(u.asked_at) over (partition by u.activity_id order by u.asked_at) as gap
    from public.path_ask_usage u
    join paths p on p.id = u.activity_id
    where u.user_id = p_user and u.ok is true
      and u.asked_at > now() - interval '8 days'
  ),
  sittings as (
    select m.*, sum(case when m.gap is null or m.gap > interval '15 minutes' then 1 else 0 end)
             over (partition by m.activity_id order by m.asked_at) as sitting
    from msgs m
  ),
  spans as (
    select activity_id, sitting, min(asked_at) as started, min(day) as day,
           ceil(extract(epoch from max(asked_at) - min(asked_at)) / 60.0)::int + 1 as minutes
    from sittings group by activity_id, sitting
  ),
  today as (select (now() at time zone 'Asia/Jerusalem')::date as d)
  select coalesce(jsonb_agg(jsonb_build_object(
    'path_id', p.id, 'path', p.name,
    'last_at', (select max(m.asked_at) from msgs m where m.activity_id = p.id),
    'today', (select jsonb_build_object(
        'messages', count(*),
        'questions', count(*) filter (where m.mode = 'ask'),
        'answers', count(*) filter (where m.verdict is not null),
        'right', count(*) filter (where m.verdict = 'right'),
        'partly', count(*) filter (where m.verdict = 'partly'),
        'wrong', count(*) filter (where m.verdict = 'wrong'),
        'minutes', coalesce((select sum(s.minutes) from spans s where s.activity_id = p.id and s.day = (select d from today)), 0))
      from msgs m where m.activity_id = p.id and m.day = (select d from today)),
    'week', (select jsonb_build_object(
        'messages', count(*),
        'questions', count(*) filter (where m.mode = 'ask'),
        'answers', count(*) filter (where m.verdict is not null),
        'right', count(*) filter (where m.verdict = 'right'),
        'partly', count(*) filter (where m.verdict = 'partly'),
        'wrong', count(*) filter (where m.verdict = 'wrong'),
        'minutes', coalesce((select sum(s.minutes) from spans s where s.activity_id = p.id and s.day > (select d from today) - 7), 0),
        'days', count(distinct m.day))
      from msgs m where m.activity_id = p.id and m.day > (select d from today) - 7),
    'topics', coalesce((select jsonb_agg(x.name order by x.n desc, x.name) from (
        select sk.name, count(*) as n
        from msgs m cross join lateral unnest(m.topic_ids) t(id)
        join learn.skills sk on sk.bank_id = p.bank and sk.id = t.id
        where m.activity_id = p.id and m.day > (select d from today) - 7
        group by sk.name order by count(*) desc, sk.name limit 3) x), '[]'::jsonb))
    order by p.name), '[]'::jsonb)
  from paths p
  where exists (select 1 from msgs m where m.activity_id = p.id);
$$;

revoke execute on function public.path_chat_stats(uuid) from public, anon;
grant execute on function public.path_chat_stats(uuid) to authenticated;
