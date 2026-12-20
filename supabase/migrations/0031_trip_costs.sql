-- flawless 0031: what a trip's paid services used, for an estimated cost (run after 0030).
--
-- The trip screen shows planners (and the admin) an estimate of what the trip chat and the
-- Live translator cost: today, the last 7 days and the whole trip. The prices are in the
-- page (trip-costs.js), so a price change needs no database change.
--
-- What changes:
--   * public.translator_usage gets two empty columns, in_tokens and out_tokens: from now on
--     the edge function translator writes how many Claude tokens each translation used.
--     Older rows keep them empty and are estimated from the number of translations.
--   * new public.trip_costs(trip, time zone): the counts behind the estimate, for a planner
--     on that trip or the admin, nobody else. It returns totals only (no questions, no
--     translations, nobody's name).
--
-- Additive: nothing existing changes meaning. Safe to run again.

alter table public.translator_usage add column if not exists in_tokens integer check (in_tokens >= 0);
alter table public.translator_usage add column if not exists out_tokens integer check (out_tokens >= 0);

-- p_tz: the person's time zone, for where "today" starts (default Asia/Jerusalem).
-- Returns { today: {...}, week: {...}, total: {...} }, each:
--   chat_questions, chat_in, chat_out            questions that got an answer, and their tokens
--   listen_seconds                               sound sent to speech-to-text
--   tr_calls, tr_chars, tr_in, tr_out, tr_untracked
--                                                translations, characters, tokens, and how many
--                                                translations have no token count (before 0031)
create or replace function public.trip_costs(p_trip uuid, p_tz text default 'Asia/Jerusalem')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text := coalesce(nullif(p_tz, ''), 'Asia/Jerusalem');
  v_today timestamptz;
  v_out jsonb := '{}'::jsonb;
  v_since timestamptz;
  v_name text;
begin
  if not public.can_plan_trip(p_trip) then
    raise exception 'Only a planner on this trip can see its costs' using errcode = '42501';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = v_tz) then
    v_tz := 'Asia/Jerusalem';
  end if;
  v_today := (date_trunc('day', now() at time zone v_tz)) at time zone v_tz;
  foreach v_name in array array['today', 'week', 'total'] loop
    v_since := case v_name when 'today' then v_today
                           when 'week' then now() - interval '7 days'
                           else '-infinity'::timestamptz end;
    v_out := v_out || jsonb_build_object(v_name, (
      select jsonb_build_object(
        'chat_questions', (select count(*) from public.trip_ask_usage
                           where activity_id = p_trip and asked_at >= v_since and ok),
        'chat_in', (select coalesce(sum(in_tokens), 0) from public.trip_ask_usage
                    where activity_id = p_trip and asked_at >= v_since and ok is not null),
        'chat_out', (select coalesce(sum(out_tokens), 0) from public.trip_ask_usage
                     where activity_id = p_trip and asked_at >= v_since and ok is not null),
        'listen_seconds', coalesce(sum(u.amount) filter (where u.kind = 'listen'), 0),
        'tr_calls', count(*) filter (where u.kind = 'translate'),
        'tr_chars', coalesce(sum(u.amount) filter (where u.kind = 'translate'), 0),
        'tr_in', coalesce(sum(u.in_tokens) filter (where u.kind = 'translate'), 0),
        'tr_out', coalesce(sum(u.out_tokens) filter (where u.kind = 'translate'), 0),
        'tr_untracked', count(*) filter (where u.kind = 'translate' and u.in_tokens is null))
      from public.translator_usage u
      where u.activity_id = p_trip and u.at >= v_since));
  end loop;
  return v_out;
end;
$$;

revoke execute on function public.trip_costs(uuid, text) from public, anon;
grant execute on function public.trip_costs(uuid, text) to authenticated;
