-- flawless 0024: Live Guide translator (trip screen > Translator).
--
-- 1. Who may use a trip's live channel. The host phone sends what the guide
--    said on the Realtime channel "trip-tr:<trip id>", and the family's phones
--    receive it. The channel is private: Supabase Realtime checks these
--    policies on realtime.messages, so only people who can open that trip
--    (an admin, or an approved member on it) can join, send or listen.
-- 2. A usage log, so the edge function `translator` can keep each trip under
--    a daily limit and the admin can see what was used. Only the edge function
--    (service role) writes it; the admin can read it.
--
-- Nothing here stores audio or what the guide said.
-- Additive: it changes no existing table, function or policy.

-- ---------------------------------------------------------------------------
-- 1. The channel

create or replace function public.translator_topic_ok(p_topic text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_trip uuid;
begin
  if p_topic is null
     or p_topic !~ '^trip-tr:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_trip := substr(p_topic, 9)::uuid;
  return exists (select 1 from public.activities a where a.id = v_trip and a.type = 'trip')
     and public.can_open_activity(v_trip);
end;
$$;

revoke execute on function public.translator_topic_ok(text) from public, anon;
grant execute on function public.translator_topic_ok(text) to authenticated;

-- Receive (broadcast and presence) on a trip channel the user may open.
drop policy if exists translator_receive on realtime.messages;
create policy translator_receive on realtime.messages
  for select to authenticated
  using (realtime.messages.extension in ('broadcast', 'presence')
         and public.translator_topic_ok(realtime.topic()));

-- Send (broadcast and presence) on the same channels.
drop policy if exists translator_send on realtime.messages;
create policy translator_send on realtime.messages
  for insert to authenticated
  with check (realtime.messages.extension in ('broadcast', 'presence')
              and public.translator_topic_ok(realtime.topic()));

-- ---------------------------------------------------------------------------
-- 2. Usage

create table if not exists public.translator_usage (
  id          bigint generated always as identity primary key,
  activity_id uuid not null references public.activities(id) on delete cascade,
  user_id     uuid references auth.users(id) on delete set null,
  kind        text not null check (kind in ('listen', 'translate')),
  -- listen: seconds of audio sent to speech-to-text; translate: Japanese characters translated
  amount      integer not null check (amount between 0 and 1000000),
  provider    text not null check (char_length(provider) between 1 and 60),
  at          timestamptz not null default now()
);

create index if not exists translator_usage_trip_at on public.translator_usage (activity_id, at);

alter table public.translator_usage enable row level security;
revoke all on public.translator_usage from anon, authenticated;
grant select on public.translator_usage to authenticated;

drop policy if exists translator_usage_admin_read on public.translator_usage;
create policy translator_usage_admin_read on public.translator_usage
  for select to authenticated
  using (public.is_admin());

-- The edge function `translator` uses the service role, which in this project has no
-- default read or write on public tables: give it just what it needs.
grant select on public.activities, public.trip_details, public.trip_plan to service_role;
grant select, insert on public.translator_usage to service_role;
