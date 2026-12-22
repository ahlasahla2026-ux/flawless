-- flawless 0051: a phone notification to the parents when a student starts a conversation in a learning
-- path's chat (run after 0050).
--
-- The edge function path-ask asks public.path_chat_alert(row) after each answer. It answers only for the
-- first message of a sitting: the student's first message on that path after 15 quiet minutes (the same
-- sittings as the Parent tab's minutes, 0050). It then returns who to tell (the parents on the path, as
-- the written-answer notification does, 0040) and what to say; the function sends it with the app's push
-- keys. The chat's words are never in it. A sitting is announced once (public.path_chat_alert_sends).
--
-- Safe to run again.

create table if not exists public.path_chat_alert_sends (
  usage_id   bigint primary key references public.path_ask_usage (id) on delete cascade,
  sent_at    timestamptz not null default now(),
  parents    int,
  phones     int,
  delivered  int
);

alter table public.path_chat_alert_sends enable row level security;
revoke all on public.path_chat_alert_sends from anon, authenticated;
grant select on public.path_chat_alert_sends to authenticated;
drop policy if exists path_chat_alert_sends_admin_read on public.path_chat_alert_sends;
create policy path_chat_alert_sends_admin_read on public.path_chat_alert_sends
  for select to authenticated using (public.is_admin());

create or replace function public.path_chat_alert(p_id bigint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  u public.path_ask_usage;
  v_parents uuid[];
begin
  select * into u from public.path_ask_usage x where x.id = p_id and x.ok is true;
  if u.id is null or u.user_id is null then
    return null;
  end if;
  -- only a student on the path starts a sitting worth telling the parents about
  if not exists (select 1 from public.activity_members sm
                 where sm.activity_id = u.activity_id and sm.user_id = u.user_id and sm.role = 'student') then
    return null;
  end if;
  -- not the first message of a sitting: an earlier message on this path in the 15 minutes before it
  if exists (select 1 from public.path_ask_usage e
             where e.activity_id = u.activity_id and e.user_id = u.user_id and e.id <> u.id
               and e.ok is not false
               and e.asked_at <= u.asked_at and e.asked_at > u.asked_at - interval '15 minutes') then
    return null;
  end if;
  select coalesce(array_agg(distinct pm.user_id), '{}') into v_parents
  from public.activity_members pm
  where pm.activity_id = u.activity_id and pm.role = 'parent' and pm.user_id <> u.user_id
    and public.reminder_recipient_ok(pm.user_id);
  if cardinality(v_parents) = 0 then
    return null;
  end if;
  insert into public.path_chat_alert_sends (usage_id) values (u.id) on conflict do nothing;
  if not found then
    return null;   -- already announced
  end if;
  return jsonb_build_object(
    'usage_id', u.id, 'path_id', u.activity_id, 'mode', coalesce(u.mode, 'ask'), 'asked_at', u.asked_at,
    'student', (select jsonb_build_object('name', m.full_name, 'email', m.email) from public.members m where m.user_id = u.user_id),
    'path', (select a.name from public.activities a where a.id = u.activity_id),
    'parents', to_jsonb(v_parents));
end;
$$;

create or replace function public.path_chat_alert_sent(p_id bigint, p_parents uuid[], p_phones int, p_delivered int, p_gone text[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.path_chat_alert_sends set parents = cardinality(p_parents), phones = p_phones, delivered = p_delivered
  where usage_id = p_id;
  delete from public.reminder_subscriptions
  where endpoint = any (coalesce(p_gone, '{}')) and user_id = any (coalesce(p_parents, '{}'));
  delete from public.push_subscriptions
  where endpoint = any (coalesce(p_gone, '{}')) and user_id = any (coalesce(p_parents, '{}'));
$$;

revoke execute on function public.path_chat_alert(bigint),
       public.path_chat_alert_sent(bigint, uuid[], int, int, text[]) from public, anon, authenticated;
grant execute on function public.path_chat_alert(bigint),
      public.path_chat_alert_sent(bigint, uuid[], int, int, text[]) to service_role;
