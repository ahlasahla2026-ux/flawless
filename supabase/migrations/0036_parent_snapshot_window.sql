-- flawless 0036: the parents' morning snapshot (0035) goes out with the first run between 07:00
-- and 10:00 Israel time, not only 07:00 to 08:00 (run after 0035).
--
-- GitHub starts the scheduled reminders workflow far less often than every 5 minutes: on
-- 21.12.2026 its runs were about an hour apart (01:09, 02:15, 03:07, 03:57, 04:53 UTC), so a
-- one-hour window could be missed entirely. Still at most once a day per parent.
--
-- Safe to run again.

create or replace function public.parent_snapshots_claim_due(p_now timestamptz default now())
returns table (user_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_local timestamp := p_now at time zone 'Asia/Jerusalem';
  v_date date := v_local::date;
  v_sched timestamptz := (v_date + time '07:00') at time zone 'Asia/Jerusalem';
begin
  if not (v_sched <= p_now and p_now < v_sched + interval '3 hours') then
    return;
  end if;
  return query
  insert into public.parent_snapshot_sends (user_id, local_date)
  select p.user_id, v_date from public.snapshot_parents() p
  on conflict do nothing
  returning parent_snapshot_sends.user_id;
end;
$$;

revoke execute on function public.parent_snapshots_claim_due(timestamptz) from public, anon, authenticated;
grant execute on function public.parent_snapshots_claim_due(timestamptz) to service_role;
