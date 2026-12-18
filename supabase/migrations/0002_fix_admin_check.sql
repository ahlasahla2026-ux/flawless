-- flawless: fix who counts as an admin.
--
-- Run this once in Supabase: SQL Editor > New query > paste this whole file > Run.
-- Safe to run again.
--
-- What was wrong: the admin check in 0001 used a table called public.admins.
-- That name is common, and if the Supabase project already had an "admins"
-- table (or someone else's email in it), any email listed there was treated
-- as a flawless admin. Such a person got the dashboard and was marked
-- approved the moment they signed in.
--
-- What this does:
-- 1. Keeps flawless admins in their own table, public.flawless_admins,
--    with only ahlasahla2026@gmail.com in it.
-- 2. Makes the admin check use that table, and only for a confirmed email.
-- 3. Removes the "approved" mark from anyone who got it only from the wrong
--    check (approved, but never approved by an admin). They see the
--    "Join flawless" screen again and can send a request.
-- It doesn't touch public.admins, in case another app uses it.

create table if not exists public.flawless_admins (
  email text primary key check (email = lower(email))
);

insert into public.flawless_admins (email)
values ('ahlasahla2026@gmail.com')
on conflict do nothing;

alter table public.flawless_admins enable row level security;
revoke all on public.flawless_admins from anon, authenticated;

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

revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Approved but never approved by an admin (decided_by is empty), and not an
-- admin: that approval came from the wrong check. Their trip and learning
-- path assignments go with the row.
delete from public.members m
where m.status = 'approved'
  and m.decided_by is null
  and not exists (select 1 from public.flawless_admins a where a.email = lower(m.email));

-- Result: who is a flawless admin now (should be one row).
select a.email as flawless_admin,
       (u.id is not null) as has_signed_in
from public.flawless_admins a
left join auth.users u on lower(u.email) = a.email;
