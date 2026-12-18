-- flawless: let an admin remove a person from flawless.
--
-- Run this once in Supabase: SQL Editor > New query > paste this whole file > Run.
-- Safe to run again.
--
-- Removing someone deletes their flawless membership and, with it, all their
-- trip and learning path assignments. Their sign-in account (in Supabase
-- Authentication) is kept, so if they sign in again they see the
-- "Join flawless" screen and can ask to join again.
-- Admins (anyone in public.flawless_admins) can't be removed this way.

create or replace function public.remove_member(p_user_id uuid)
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

  if exists (
    select 1
    from public.members m
    join public.flawless_admins a on a.email = lower(m.email)
    where m.user_id = p_user_id
  ) or p_user_id = auth.uid() then
    raise exception 'an admin can''t be removed';
  end if;

  -- trip_members and learning_path_members rows go with it (on delete cascade).
  delete from public.members where user_id = p_user_id;

  if not found then
    raise exception 'no such person';
  end if;
end;
$$;

revoke execute on function public.remove_member(uuid) from public, anon;
grant execute on function public.remove_member(uuid) to authenticated;
