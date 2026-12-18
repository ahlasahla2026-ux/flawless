-- flawless: members, join requests, trips and learning paths.
--
-- Run this once in Supabase: SQL Editor > New query > paste this whole file > Run.
-- It is safe to run again; it only creates what is missing.
--
-- Security model
-- * The page uses the public anon key, so every rule lives here, in the database.
-- * Row level security (RLS) is on for every table.
-- * Admins are listed in public.flawless_admins by email. Nobody can read or change that
--   table through the app; only you can, here in the SQL editor.
-- * Anyone who signs in can ask to join. Only an admin can approve or decline,
--   create trips and learning paths, and assign people to them.
-- * An approved member can see only the trips and learning paths they are assigned to.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.flawless_admins (
  email text primary key check (email = lower(email))
);

insert into public.flawless_admins (email)
values ('ahlasahla2026@gmail.com')
on conflict do nothing;

-- One row per person who asked to join (or was let in as an admin).
-- A pending row is a join request.
create table if not exists public.members (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  email        text not null,
  full_name    text,
  avatar_url   text,
  message      text check (char_length(message) <= 500),
  status       text not null default 'pending'
               check (status in ('pending', 'approved', 'declined')),
  requested_at timestamptz not null default now(),
  decided_at   timestamptz,
  decided_by   uuid references auth.users (id) on delete set null
);

create index if not exists members_status_idx on public.members (status, requested_at desc);

create table if not exists public.trips (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 120),
  starts_on  date,
  ends_on    date,
  created_at timestamptz not null default now(),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);

create table if not exists public.trip_members (
  trip_id     uuid not null references public.trips (id) on delete cascade,
  user_id     uuid not null references public.members (user_id) on delete cascade,
  assigned_at timestamptz not null default now(),
  primary key (trip_id, user_id)
);

create index if not exists trip_members_user_idx on public.trip_members (user_id);

create table if not exists public.learning_paths (
  id         uuid primary key default gen_random_uuid(),
  subject    text not null check (char_length(subject) between 1 and 80),
  title      text check (char_length(title) <= 120),
  created_at timestamptz not null default now()
);

create table if not exists public.learning_path_members (
  path_id     uuid not null references public.learning_paths (id) on delete cascade,
  user_id     uuid not null references public.members (user_id) on delete cascade,
  assigned_at timestamptz not null default now(),
  primary key (path_id, user_id)
);

create index if not exists learning_path_members_user_idx on public.learning_path_members (user_id);

-- ---------------------------------------------------------------------------
-- Helper functions
-- ---------------------------------------------------------------------------

-- True when the signed-in user's confirmed email is in public.flawless_admins.
-- (A flawless-specific table, so an "admins" table from another app in the
-- same Supabase project can't make someone a flawless admin.)
-- The email is read from auth.users (set by Supabase Auth), not from anything
-- the browser sends.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users u
    join public.flawless_admins a on a.email = lower(u.email)
    where u.id = auth.uid()
      and u.email_confirmed_at is not null
  );
$$;

-- True when the signed-in user is an approved member.
create or replace function public.is_approved_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.members m
    where m.user_id = auth.uid() and m.status = 'approved'
  );
$$;

-- What the page needs to know about the signed-in user.
-- An admin is added to members as approved the first time, so they can be
-- assigned to trips and learning paths like anyone else.
create or replace function public.whoami()
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  u auth.users%rowtype;
  admin boolean;
  st text;
begin
  if uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  select * into u from auth.users where id = uid;
  admin := public.is_admin();

  if admin then
    insert into public.members (user_id, email, full_name, avatar_url, status, decided_at)
    values (
      uid,
      lower(u.email),
      coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
      u.raw_user_meta_data ->> 'avatar_url',
      'approved',
      now()
    )
    on conflict (user_id) do update
      set status = 'approved',
          decided_at = coalesce(public.members.decided_at, now());
  end if;

  select status into st from public.members where user_id = uid;

  return json_build_object(
    'is_admin', admin,
    'status', coalesce(st, 'none'),
    'email', lower(u.email)
  );
end;
$$;

-- Ask to join flawless. Name and email come from the sign-in, not from the page.
-- Asking again after a decline makes the request pending again.
-- An approved member stays approved.
create or replace function public.request_to_join(p_message text default null)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  u auth.users%rowtype;
  msg text := nullif(left(trim(coalesce(p_message, '')), 500), '');
  st text;
begin
  if uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  select * into u from auth.users where id = uid;

  insert into public.members (user_id, email, full_name, avatar_url, message, status)
  values (
    uid,
    lower(u.email),
    coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
    u.raw_user_meta_data ->> 'avatar_url',
    msg,
    'pending'
  )
  on conflict (user_id) do update
    set message      = excluded.message,
        full_name    = excluded.full_name,
        avatar_url   = excluded.avatar_url,
        status       = case when public.members.status = 'approved' then 'approved' else 'pending' end,
        requested_at = case when public.members.status = 'approved' then public.members.requested_at else now() end,
        decided_at   = case when public.members.status = 'approved' then public.members.decided_at else null end,
        decided_by   = case when public.members.status = 'approved' then public.members.decided_by else null end
  returning status into st;

  return st;
end;
$$;

-- Approve or decline a join request. Admins only.
create or replace function public.decide_join_request(p_user_id uuid, p_approve boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only an admin can do this' using errcode = '42501';
  end if;

  update public.members
     set status     = case when p_approve then 'approved' else 'declined' end,
         decided_at = now(),
         decided_by = auth.uid()
   where user_id = p_user_id;

  if not found then
    raise exception 'no such request';
  end if;

  -- A declined person loses any assignments they had.
  if not p_approve then
    delete from public.trip_members where user_id = p_user_id;
    delete from public.learning_path_members where user_id = p_user_id;
  end if;
end;
$$;

-- Only approved members can be assigned.
create or replace function public.assignee_is_approved()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.members where user_id = new.user_id and status = 'approved'
  ) then
    raise exception 'only approved members can be assigned';
  end if;
  return new;
end;
$$;

drop trigger if exists trip_members_approved on public.trip_members;
create trigger trip_members_approved
  before insert or update on public.trip_members
  for each row execute function public.assignee_is_approved();

drop trigger if exists learning_path_members_approved on public.learning_path_members;
create trigger learning_path_members_approved
  before insert or update on public.learning_path_members
  for each row execute function public.assignee_is_approved();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.flawless_admins       enable row level security;
alter table public.members               enable row level security;
alter table public.trips                 enable row level security;
alter table public.trip_members          enable row level security;
alter table public.learning_paths        enable row level security;
alter table public.learning_path_members enable row level security;

-- flawless_admins: no policies at all, so the app can't read or change it.

-- members: you see your own row; an admin sees everyone.
-- Changes go through request_to_join and decide_join_request only.
drop policy if exists "members: read own or admin" on public.members;
create policy "members: read own or admin" on public.members
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- trips: admins manage; approved members read the trips they're on.
drop policy if exists "trips: admin all" on public.trips;
create policy "trips: admin all" on public.trips
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "trips: members read own" on public.trips;
create policy "trips: members read own" on public.trips
  for select to authenticated
  using (
    public.is_approved_member()
    and exists (
      select 1 from public.trip_members tm
      where tm.trip_id = trips.id and tm.user_id = auth.uid()
    )
  );

drop policy if exists "trip_members: admin all" on public.trip_members;
create policy "trip_members: admin all" on public.trip_members
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "trip_members: read own" on public.trip_members;
create policy "trip_members: read own" on public.trip_members
  for select to authenticated
  using (user_id = auth.uid() and public.is_approved_member());

-- learning paths: same pattern as trips.
drop policy if exists "learning_paths: admin all" on public.learning_paths;
create policy "learning_paths: admin all" on public.learning_paths
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "learning_paths: members read own" on public.learning_paths;
create policy "learning_paths: members read own" on public.learning_paths
  for select to authenticated
  using (
    public.is_approved_member()
    and exists (
      select 1 from public.learning_path_members lm
      where lm.path_id = learning_paths.id and lm.user_id = auth.uid()
    )
  );

drop policy if exists "learning_path_members: admin all" on public.learning_path_members;
create policy "learning_path_members: admin all" on public.learning_path_members
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "learning_path_members: read own" on public.learning_path_members;
create policy "learning_path_members: read own" on public.learning_path_members
  for select to authenticated
  using (user_id = auth.uid() and public.is_approved_member());

-- ---------------------------------------------------------------------------
-- Grants: signed-out visitors (anon) get nothing; signed-in users get only
-- what the policies above allow.
-- ---------------------------------------------------------------------------

revoke all on public.flawless_admins, public.members, public.trips, public.trip_members,
              public.learning_paths, public.learning_path_members
  from anon, authenticated;

grant select on public.members to authenticated;
grant select, insert, update, delete on public.trips, public.trip_members,
      public.learning_paths, public.learning_path_members to authenticated;

revoke execute on function public.is_admin(), public.is_approved_member(), public.whoami(),
       public.request_to_join(text), public.decide_join_request(uuid, boolean),
       public.assignee_is_approved()
  from public, anon;

grant execute on function public.is_admin(), public.is_approved_member(), public.whoami(),
      public.request_to_join(text), public.decide_join_request(uuid, boolean)
  to authenticated;
