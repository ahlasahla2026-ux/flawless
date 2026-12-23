-- flawless 0053: every error or warning anyone meets in the app is kept, and the people who watch errors
-- get a phone notification (run after 0052).
--
-- The page reports on its own, with nothing for the person to tap (errors.js): error messages it shows,
-- a call to the database or an edge function that fails, a script error, and a screen that stays on
-- "Loading…" or "Checking…" for too long. public.report_app_error keeps it in public.app_errors. The same
-- message from the same person within 10 minutes only adds to the count of the row before it.
--
-- Who is told: the admins and the people in public.error_watchers (the admin adds them). The edge
-- function notify-error asks public.app_error_alert, which says whether to tell (once per row in 10
-- minutes, at most 30 notifications from one person in a day) and to whom. The watchers see the list
-- with public.app_errors_list (the "Errors" screen, /?go=errors).
--
-- Safe to run again.

create table if not exists public.error_watchers (
  user_id   uuid primary key references auth.users (id) on delete cascade,
  added_at  timestamptz not null default now()
);
alter table public.error_watchers enable row level security;
revoke all on public.error_watchers from anon, authenticated;
grant select, insert, delete on public.error_watchers to authenticated;
drop policy if exists error_watchers_admin on public.error_watchers;
create policy error_watchers_admin on public.error_watchers
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

create table if not exists public.app_errors (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('error', 'warning')),
  source      text not null check (char_length(source) <= 20),
  place       text check (char_length(place) <= 200),
  message     text not null check (char_length(message) between 1 and 500),
  detail      text check (char_length(detail) <= 2000),
  version     text check (char_length(version) <= 40),
  agent       text check (char_length(agent) <= 200),
  first_at    timestamptz not null default now(),
  last_at     timestamptz not null default now(),
  count       int not null default 1,
  pushed_at   timestamptz,
  pushed_count int
);
create index if not exists app_errors_by_user on public.app_errors (user_id, last_at desc);
create index if not exists app_errors_by_time on public.app_errors (last_at desc);
alter table public.app_errors enable row level security;
revoke all on public.app_errors from anon, authenticated;

-- Does the signed-in person watch errors? (the admins and the watchers)
create or replace function public.i_watch_errors()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin()
      or (public.is_approved_member() and exists (select 1 from public.error_watchers w where w.user_id = auth.uid()));
$$;

-- The page reports what went wrong. Returns {id, alert}: alert is true when a notification may be due.
create or replace function public.report_app_error(
  p_kind text, p_source text, p_place text, p_message text, p_detail text default null,
  p_version text default null, p_agent text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_msg text := left(btrim(regexp_replace(coalesce(p_message, ''), '[[:cntrl:]]+', ' ', 'g')), 500);
  v_kind text := case when p_kind = 'warning' then 'warning' else 'error' end;
  v_id bigint;
  v_pushed timestamptz;
begin
  if v_user is null or not (public.is_admin() or public.is_approved_member()) or v_msg = '' then
    return null;
  end if;
  -- a page stuck in a loop can't fill the table: at most 300 rows a person a day
  if (select count(*) from public.app_errors e where e.user_id = v_user and e.first_at > now() - interval '1 day') >= 300 then
    return null;
  end if;
  update public.app_errors e
     set count = e.count + 1, last_at = now(),
         place = coalesce(left(p_place, 200), e.place), detail = coalesce(left(p_detail, 2000), e.detail)
   where e.id = (select x.id from public.app_errors x
                 where x.user_id = v_user and x.kind = v_kind and x.message = v_msg
                   and x.last_at > now() - interval '10 minutes'
                 order by x.id desc limit 1)
  returning e.id, e.pushed_at into v_id, v_pushed;
  if v_id is null then
    insert into public.app_errors (user_id, kind, source, place, message, detail, version, agent)
    values (v_user, v_kind, left(coalesce(nullif(btrim(p_source), ''), 'page'), 20), left(p_place, 200), v_msg,
            left(p_detail, 2000), left(p_version, 40), left(p_agent, 200))
    returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id, 'alert', v_pushed is null or v_pushed < now() - interval '10 minutes');
end;
$$;

-- For notify-error (service role): may p_id be announced now, by its own reporter p_user? Marks it sent
-- and returns what to say and to whom, or null.
create or replace function public.app_error_alert(p_id bigint, p_user uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  e public.app_errors;
  v_watchers uuid[];
begin
  select * into e from public.app_errors x where x.id = p_id and x.user_id = p_user for update;
  if e.id is null or (e.pushed_at is not null and e.pushed_at > now() - interval '10 minutes') then
    return null;
  end if;
  if (select count(*) from public.app_errors x
      where x.user_id = p_user and x.pushed_at > now() - interval '1 day') >= 30 then
    return null;
  end if;
  select coalesce(array_agg(distinct w.uid), '{}') into v_watchers
  from (select u.id as uid from auth.users u join public.flawless_admins a on a.email = lower(u.email)
        union select ew.user_id from public.error_watchers ew) w
  where public.reminder_recipient_ok(w.uid);
  if cardinality(v_watchers) = 0 then
    return null;
  end if;
  update public.app_errors set pushed_at = now(), pushed_count = count where id = e.id;
  return jsonb_build_object(
    'id', e.id, 'kind', e.kind, 'source', e.source, 'place', e.place, 'message', e.message,
    'count', e.count, 'at', e.last_at,
    'who', (select jsonb_build_object('name', m.full_name, 'email', m.email) from public.members m where m.user_id = e.user_id),
    'watchers', to_jsonb(v_watchers));
end;
$$;

create or replace function public.app_error_alert_sent(p_watchers uuid[], p_gone text[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.reminder_subscriptions
  where endpoint = any (coalesce(p_gone, '{}')) and user_id = any (coalesce(p_watchers, '{}'));
  delete from public.push_subscriptions
  where endpoint = any (coalesce(p_gone, '{}')) and user_id = any (coalesce(p_watchers, '{}'));
$$;

-- The Errors screen: the newest rows, with who met them.
create or replace function public.app_errors_list(p_limit int default 200)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.i_watch_errors() then
    raise exception 'only the people who watch errors can see them' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
            'id', e.id, 'kind', e.kind, 'source', e.source, 'place', e.place, 'message', e.message,
            'detail', e.detail, 'version', e.version, 'agent', e.agent, 'count', e.count,
            'first_at', e.first_at, 'last_at', e.last_at,
            'who', coalesce(m.full_name, m.email)) order by e.last_at desc), '[]'::jsonb)
          from (select * from public.app_errors order by last_at desc limit least(greatest(coalesce(p_limit, 200), 1), 500)) e
          left join public.members m on m.user_id = e.user_id);
end;
$$;

revoke all on function public.i_watch_errors(), public.report_app_error(text, text, text, text, text, text, text),
  public.app_errors_list(int) from public, anon;
grant execute on function public.i_watch_errors(), public.report_app_error(text, text, text, text, text, text, text),
  public.app_errors_list(int) to authenticated;
revoke all on function public.app_error_alert(bigint, uuid), public.app_error_alert_sent(uuid[], text[])
  from public, anon, authenticated;
grant execute on function public.app_error_alert(bigint, uuid), public.app_error_alert_sent(uuid[], text[]) to service_role;
