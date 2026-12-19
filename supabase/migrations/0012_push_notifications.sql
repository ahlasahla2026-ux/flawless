-- flawless 0012: phone notifications (Web Push) for an activity, starting with
-- tournament score changes.
--
--   * public.push_subscriptions: one row per phone (browser) per activity that
--     asked for notifications. Only the edge function notify-score reads the
--     keys; the page adds and removes rows through push_subscribe and
--     push_unsubscribe, and asks push_is_on whether this phone is on.
--   * public.push_keys: this app's VAPID key pair, made once by notify-score
--     on its first call. The private half never leaves the server: no page or
--     person can read this table; the page gets the public half from
--     notify-score.
--   * public.tournament_push_state: what was last announced for each match, so
--     the same score is never sent twice (e.g. when only the court changed).
--
-- Who gets a notification: whoever subscribed and can still open the activity
-- (the admin, or an approved member assigned to it). This is checked again at
-- every send, so taking someone off the activity stops their notifications.

create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  activity_id uuid not null references public.activities (id) on delete cascade,
  endpoint    text not null check (char_length(endpoint) <= 1000 and endpoint ~ '^https://'),
  p256dh      text not null check (char_length(p256dh) between 80 and 100),
  auth        text not null check (char_length(auth) between 16 and 40),
  created_at  timestamptz not null default now(),
  unique (activity_id, endpoint)
);

create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

create table if not exists public.tournament_push_state (
  match_id uuid primary key references public.tournament_matches (id) on delete cascade,
  sig      text not null,
  sent_at  timestamptz not null default now()
);

create table if not exists public.push_keys (
  id          smallint primary key default 1 check (id = 1),
  public_key  text not null,
  private_key text not null,
  created_at  timestamptz not null default now()
);

alter table public.push_keys enable row level security;
revoke all on public.push_keys from anon, authenticated;

alter table public.push_subscriptions enable row level security;
alter table public.tournament_push_state enable row level security;
-- No policies: the page never reads these tables directly.
revoke all on public.push_subscriptions, public.tournament_push_state from anon, authenticated;

-- This phone wants notifications for this activity.
create or replace function public.push_subscribe(p_activity uuid, p_endpoint text, p_p256dh text, p_auth text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.can_open_activity(p_activity) then
    raise exception 'this activity isn''t open to you' using errcode = '42501';
  end if;
  insert into public.push_subscriptions (user_id, activity_id, endpoint, p256dh, auth)
  values (auth.uid(), p_activity, p_endpoint, p_p256dh, p_auth)
  on conflict (activity_id, endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
end;
$$;

-- This phone no longer wants them. The endpoint is only known to the phone.
create or replace function public.push_unsubscribe(p_activity uuid, p_endpoint text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.push_subscriptions
  where activity_id = p_activity and endpoint = p_endpoint and auth.uid() is not null;
$$;

create or replace function public.push_is_on(p_activity uuid, p_endpoint text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.push_subscriptions s
                 where s.activity_id = p_activity and s.endpoint = p_endpoint and s.user_id = auth.uid());
$$;

-- For the edge function (service role): the phones to notify for an activity.
create or replace function public.push_targets(p_activity uuid)
returns table (id uuid, endpoint text, p256dh text, auth text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, s.endpoint, s.p256dh, s.auth
  from public.push_subscriptions s
  join auth.users u on u.id = s.user_id
  where s.activity_id = p_activity
    and (exists (select 1 from public.flawless_admins a
                 where a.email = lower(u.email) and u.email_confirmed_at is not null)
         or exists (select 1 from public.members m
                    join public.activity_members am on am.user_id = m.user_id
                    where m.user_id = s.user_id and m.status = 'approved' and am.activity_id = p_activity));
$$;

-- For the edge function: records that a match's state is being announced.
-- Returns false when exactly this state was already announced.
create or replace function public.push_claim_match(p_match uuid, p_sig text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.tournament_push_state (match_id, sig)
  values (p_match, p_sig)
  on conflict (match_id) do update set sig = excluded.sig, sent_at = now()
    where public.tournament_push_state.sig is distinct from excluded.sig
  returning match_id into v_id;
  return v_id is not null;
end;
$$;

revoke execute on function public.push_subscribe(uuid, text, text, text), public.push_unsubscribe(uuid, text),
       public.push_is_on(uuid, text), public.push_targets(uuid), public.push_claim_match(uuid, text)
  from public, anon, authenticated;
grant execute on function public.push_subscribe(uuid, text, text, text), public.push_unsubscribe(uuid, text),
      public.push_is_on(uuid, text)
  to authenticated;
grant execute on function public.push_targets(uuid), public.push_claim_match(uuid, text) to service_role;

-- The edge function notify-score reads and writes these with the service role,
-- which this project doesn't give table rights by default.
grant select, insert, update on public.push_keys to service_role;
grant select, delete on public.push_subscriptions to service_role;
grant select on public.tournament_matches, public.tournament_details to service_role;
