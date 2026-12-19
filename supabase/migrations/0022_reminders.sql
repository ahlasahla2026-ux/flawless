-- flawless 0022: reminders the admin sets for each person (run after 0021).
--
-- The admin gives a person one or more reminders, each with:
--   * a time of day (Israel time, Asia/Jerusalem),
--   * the days of the week it repeats on (0 = Sunday ... 6 = Saturday),
--   * the message,
--   * which of the person's activities it's about, or all of them (no rows in
--     reminder_activities). When "add what's left today" is on, the notification
--     adds a short line from those activities (today's rounds, practice test,
--     written question), read the same way the "היום שלי" screen reads it.
--
-- How it's sent: a Web Push notification to the person's phones, with the same
-- keys as the tournament score notifications (0012). The edge function
-- send-reminders runs every few minutes (a scheduled GitHub Actions workflow in
-- the repository: no database add-on), asks reminders_claim_due() which ones are
-- due now, and sends them. A reminder goes out at most once a day: the first run
-- at or after its time claims it in reminder_sends. A run more than an hour late
-- sends nothing for that time, and a reminder added or moved to a time that has
-- already passed today starts tomorrow.
--
-- Which phones: those the person turned reminders on for (reminder_subscriptions),
-- plus any phone of theirs already getting notifications for an activity (0012).
-- Only while they are still the admin or an approved member.
--
-- Additive and safe to run again.

create table if not exists public.reminders (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  at_time      time not null,
  days         smallint[] not null
               check (cardinality(days) between 1 and 7 and days <@ array[0,1,2,3,4,5,6]::smallint[]),
  message      text not null check (char_length(btrim(message)) between 1 and 300),
  with_summary boolean not null default true,
  active       boolean not null default true,
  -- Not sent for a time before this (set when the reminder is made, or its time or days change).
  active_from  timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists reminders_user_idx on public.reminders (user_id);

create table if not exists public.reminder_activities (
  reminder_id uuid not null references public.reminders (id) on delete cascade,
  activity_id uuid not null references public.activities (id) on delete cascade,
  primary key (reminder_id, activity_id)
);

-- One row per reminder per day it was sent (Israel date).
create table if not exists public.reminder_sends (
  reminder_id uuid not null references public.reminders (id) on delete cascade,
  local_date  date not null,
  claimed_at  timestamptz not null default now(),
  phones      int,
  delivered   int,
  primary key (reminder_id, local_date)
);

-- A phone (browser) that wants this person's reminders.
create table if not exists public.reminder_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  endpoint   text not null unique check (char_length(endpoint) <= 1000 and endpoint ~ '^https://'),
  p256dh     text not null check (char_length(p256dh) between 80 and 100),
  auth       text not null check (char_length(auth) between 16 and 40),
  created_at timestamptz not null default now()
);

create index if not exists reminder_subscriptions_user_idx on public.reminder_subscriptions (user_id);

alter table public.reminders enable row level security;
alter table public.reminder_activities enable row level security;
alter table public.reminder_sends enable row level security;
alter table public.reminder_subscriptions enable row level security;
revoke all on public.reminders, public.reminder_activities, public.reminder_sends, public.reminder_subscriptions
  from anon, authenticated;

-- The admin reads reminders straight from the tables; every change goes through reminder_save
-- and reminder_delete below. Nobody else reads them directly (my_reminders is for the person).
grant select on public.reminders, public.reminder_activities, public.reminder_sends to authenticated;
drop policy if exists reminders_admin_read on public.reminders;
create policy reminders_admin_read on public.reminders for select to authenticated using (public.is_admin());
drop policy if exists reminder_activities_admin_read on public.reminder_activities;
create policy reminder_activities_admin_read on public.reminder_activities for select to authenticated using (public.is_admin());
drop policy if exists reminder_sends_admin_read on public.reminder_sends;
create policy reminder_sends_admin_read on public.reminder_sends for select to authenticated using (public.is_admin());

-- Time or days changed: start from now, so a time that already passed today waits for tomorrow.
create or replace function public.reminders_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  if tg_op = 'INSERT' or new.at_time is distinct from old.at_time or new.days is distinct from old.days
     or (new.active and not old.active) then
    new.active_from := now();
  end if;
  return new;
end;
$$;

drop trigger if exists reminders_touch on public.reminders;
create trigger reminders_touch before insert or update on public.reminders
  for each row execute function public.reminders_touch();

-- Is this person still someone flawless sends to: the admin, or an approved member?
create or replace function public.reminder_recipient_ok(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from auth.users u join public.flawless_admins a on a.email = lower(u.email)
                 where u.id = p_user and u.email_confirmed_at is not null)
      or exists (select 1 from public.members m where m.user_id = p_user and m.status = 'approved');
$$;

-- ---------------------------------------------------------------------------
-- The admin: make or change a reminder (p_id null makes a new one), and delete one.
-- p_activities: the activities it is about; empty or null means all of them.
-- ---------------------------------------------------------------------------
create or replace function public.reminder_save(
  p_id uuid, p_user uuid, p_time time, p_days int[], p_message text,
  p_activities uuid[] default null, p_with_summary boolean default true, p_active boolean default true)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid := p_id;
  v_days smallint[];
begin
  if not public.is_admin() then
    raise exception 'only an admin can set reminders' using errcode = '42501';
  end if;
  if p_user is null or not public.reminder_recipient_ok(p_user) then
    raise exception 'reminders are only for approved people' using errcode = '22023';
  end if;
  select array_agg(distinct d order by d)::smallint[] into v_days from unnest(p_days) d where d between 0 and 6;
  if v_days is null then
    raise exception 'pick at least one day' using errcode = '22023';
  end if;
  if p_time is null then
    raise exception 'pick a time' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_message, ''))) = 0 then
    raise exception 'write the reminder''s message' using errcode = '22023';
  end if;

  if v_id is null then
    insert into public.reminders (user_id, at_time, days, message, with_summary, active)
    values (p_user, date_trunc('minute', date '2000-01-01' + p_time)::time, v_days, btrim(p_message), coalesce(p_with_summary, true), coalesce(p_active, true))
    returning id into v_id;
  else
    update public.reminders
    set at_time = date_trunc('minute', date '2000-01-01' + p_time)::time, days = v_days, message = btrim(p_message),
        with_summary = coalesce(p_with_summary, true), active = coalesce(p_active, true)
    where id = v_id and user_id = p_user;
    if not found then
      raise exception 'that reminder isn''t there any more' using errcode = 'P0002';
    end if;
    delete from public.reminder_activities where reminder_id = v_id;
  end if;

  insert into public.reminder_activities (reminder_id, activity_id)
  select v_id, a.id from public.activities a where a.id = any (coalesce(p_activities, '{}'))
  on conflict do nothing;
  return v_id;
end;
$$;

create or replace function public.reminder_delete(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only an admin can delete reminders' using errcode = '42501';
  end if;
  delete from public.reminders where id = p_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- The person: their own reminders, and turning them on or off on this phone.
-- ---------------------------------------------------------------------------
create or replace function public.my_reminders()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'at_time', to_char(r.at_time, 'HH24:MI'), 'days', r.days, 'message', r.message,
           'activities', (select coalesce(jsonb_agg(a.name order by a.name), '[]'::jsonb)
                          from public.reminder_activities ra join public.activities a on a.id = ra.activity_id
                          where ra.reminder_id = r.id))
         order by r.at_time), '[]'::jsonb)
  from public.reminders r
  where r.user_id = auth.uid() and r.active;
$$;

create or replace function public.reminders_device_on(p_endpoint text, p_p256dh text, p_auth text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.reminder_recipient_ok(auth.uid()) then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  insert into public.reminder_subscriptions (user_id, endpoint, p256dh, auth)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
end;
$$;

create or replace function public.reminders_device_off(p_endpoint text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.reminder_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;

create or replace function public.reminders_device_is_on(p_endpoint text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.reminder_subscriptions s where s.endpoint = p_endpoint and s.user_id = auth.uid());
$$;

-- ---------------------------------------------------------------------------
-- For the edge function send-reminders (service role only)
-- ---------------------------------------------------------------------------

-- The reminders due now, each claimed for today so no other run sends it again.
create or replace function public.reminders_claim_due(p_now timestamptz default now())
returns table (reminder_id uuid, user_id uuid, message text, with_summary boolean, activity_ids uuid[], due_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_local timestamp := p_now at time zone 'Asia/Jerusalem';
  v_date date := v_local::date;
  v_dow int := extract(dow from v_local)::int;
begin
  return query
  with due as (
    select r.id, r.user_id, r.message, r.with_summary, r.active_from,
           ((v_date + r.at_time) at time zone 'Asia/Jerusalem') as sched
    from public.reminders r
    where r.active and v_dow = any (r.days)
  ), ok as (
    select d.* from due d
    where d.sched <= p_now and p_now < d.sched + interval '60 minutes'
      and d.sched >= d.active_from
      and public.reminder_recipient_ok(d.user_id)
  ), claimed as (
    insert into public.reminder_sends (reminder_id, local_date)
    select ok.id, v_date from ok
    on conflict do nothing
    returning reminder_sends.reminder_id as rid
  )
  select ok.id, ok.user_id, ok.message, ok.with_summary,
         coalesce((select array_agg(ra.activity_id) from public.reminder_activities ra where ra.reminder_id = ok.id),
                  '{}'::uuid[]),
         ok.sched
  from ok join claimed c on c.rid = ok.id;
end;
$$;

-- What's on today for this person in these activities (all of theirs when the list is empty):
-- each learning path they are a student on, with its test card (the same one "היום שלי" reads),
-- and each trip or tournament that is on today.
create or replace function public.reminder_today(p_user uuid, p_activities uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Jerusalem')::date;
  v_out jsonb := '[]'::jsonb;
  v_card jsonb;
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  r record;
begin
  -- The learning-path functions answer for the signed-in person. Here (the service role, from
  -- send-reminders) there is none, so read as the reminder's person, for this transaction only,
  -- exactly what they would see on "היום שלי".
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  for r in
    select a.id, a.type, a.name, a.starts_on, a.ends_on, am.role, lp.bank
    from public.activity_members am
    join public.activities a on a.id = am.activity_id
    left join public.learning_path_details lp on lp.activity_id = a.id
    where am.user_id = p_user
      and (cardinality(coalesce(p_activities, '{}')) = 0 or a.id = any (p_activities))
    order by a.name
  loop
    if r.type = 'learning_path' and r.role = 'student' and r.bank is not null then
      begin
        v_card := learn.test_card(p_user, r.id);
      exception when others then
        v_card := null; -- one path that can't be read doesn't stop the reminder
      end;
      v_out := v_out || jsonb_build_object('id', r.id, 'type', r.type, 'name', r.name, 'card', v_card);
    elsif r.type in ('trip', 'tournament') and r.starts_on is not null
          and r.starts_on <= v_today and v_today <= coalesce(r.ends_on, r.starts_on) then
      v_out := v_out || jsonb_build_object('id', r.id, 'type', r.type, 'name', r.name, 'on_today', true);
    end if;
  end loop;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  return v_out;
end;
$$;

-- The phones to send this person's reminders to, one row per phone.
create or replace function public.reminder_targets(p_user uuid)
returns table (endpoint text, p256dh text, auth text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (x.endpoint) x.endpoint, x.p256dh, x.auth
  from (
    select s.endpoint, s.p256dh, s.auth, 1 as pref, s.created_at from public.reminder_subscriptions s where s.user_id = p_user
    union all
    select s.endpoint, s.p256dh, s.auth, 2, s.created_at from public.push_subscriptions s where s.user_id = p_user
  ) x
  where public.reminder_recipient_ok(p_user)
  order by x.endpoint, x.pref, x.created_at desc;
$$;

-- After a send: how many phones, how many took it, and drop the phones the push service says are gone.
create or replace function public.reminder_sent(p_reminder uuid, p_date date, p_phones int, p_delivered int, p_gone text[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.reminder_sends set phones = p_phones, delivered = p_delivered
  where reminder_id = p_reminder and local_date = p_date;
  delete from public.reminder_subscriptions
  where endpoint = any (coalesce(p_gone, '{}'))
    and user_id = (select r.user_id from public.reminders r where r.id = p_reminder);
  delete from public.push_subscriptions
  where endpoint = any (coalesce(p_gone, '{}'))
    and user_id = (select r.user_id from public.reminders r where r.id = p_reminder);
$$;

-- The admin: how many phones would get this person's reminders now.
create or replace function public.reminder_phone_count(p_user uuid)
returns int
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only an admin can see this' using errcode = '42501';
  end if;
  return (select count(*) from public.reminder_targets(p_user));
end;
$$;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------
revoke execute on function public.reminders_touch(), public.reminder_recipient_ok(uuid),
       public.reminder_save(uuid, uuid, time, int[], text, uuid[], boolean, boolean), public.reminder_delete(uuid),
       public.my_reminders(), public.reminders_device_on(text, text, text), public.reminders_device_off(text),
       public.reminders_device_is_on(text), public.reminders_claim_due(timestamptz), public.reminder_today(uuid, uuid[]),
       public.reminder_targets(uuid), public.reminder_sent(uuid, date, int, int, text[]),
       public.reminder_phone_count(uuid)
  from public, anon, authenticated;
grant execute on function public.reminder_save(uuid, uuid, time, int[], text, uuid[], boolean, boolean),
      public.reminder_delete(uuid), public.my_reminders(), public.reminders_device_on(text, text, text),
      public.reminders_device_off(text), public.reminders_device_is_on(text), public.reminder_phone_count(uuid)
  to authenticated;
grant execute on function public.reminders_claim_due(timestamptz), public.reminder_today(uuid, uuid[]),
      public.reminder_targets(uuid), public.reminder_sent(uuid, date, int, int, text[])
  to service_role;
-- send-reminders reads the app's push keys with the service role (same as notify-score, PR 16).
grant select on public.push_keys to service_role;
