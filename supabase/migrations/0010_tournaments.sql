-- flawless 0010: a third activity type, "tournament".
--
-- A tournament follows one player through one draw on one day (or a few):
-- its rounds, each match's players, game scores and live state.
--
--   * public.tournament_details: the event, the venue, the draw, the player
--     to follow and the link to the draws page the results come from
--   * public.tournament_matches: one row per match. win_to/lose_to say
--     where the winner and the loser play next, so recording a result fills
--     the next round by itself.
--
-- Everyone on the activity reads it; the admin records scores. The page
-- reads the matches again every 30 seconds while it is open.

-- The new type.
alter table public.activities drop constraint if exists activities_type_check;
alter table public.activities
  add constraint activities_type_check check (type in ('trip', 'learning_path', 'tournament'));

create table if not exists public.tournament_details (
  activity_id uuid primary key references public.activities (id) on delete cascade,
  event       text check (char_length(event) <= 160),
  venue       text check (char_length(venue) <= 160),
  draw_name   text check (char_length(draw_name) <= 80),
  player      text check (char_length(player) <= 80),
  source_url  text check (char_length(source_url) <= 500 and source_url ~ '^https://'),
  checked_at  timestamptz
);

drop trigger if exists tournament_details_type on public.tournament_details;
create trigger tournament_details_type
  before insert or update on public.tournament_details
  for each row execute function public.details_match_type('tournament');

create table if not exists public.tournament_matches (
  id          uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.tournament_details (activity_id) on delete cascade,
  round       smallint not null check (round between 1 and 12),
  round_name  text not null check (char_length(round_name) between 1 and 40),
  label       text check (char_length(label) <= 40),
  seq         smallint not null default 1,
  p1          text check (char_length(p1) <= 80),
  p1_club     text check (char_length(p1_club) <= 80),
  p2          text check (char_length(p2) <= 80),
  p2_club     text check (char_length(p2_club) <= 80),
  -- Game scores, e.g. [[21,18],[19,21],[21,15]] (player 1 first).
  games       jsonb not null default '[]'::jsonb check (jsonb_typeof(games) = 'array'),
  status      text not null default 'scheduled' check (status in ('scheduled', 'live', 'done')),
  winner      smallint check (winner in (1, 2)),
  starts_at   timestamptz,
  court       text check (char_length(court) <= 40),
  win_to      uuid references public.tournament_matches (id) on delete set null,
  win_slot    smallint check (win_slot in (1, 2)),
  lose_to     uuid references public.tournament_matches (id) on delete set null,
  lose_slot   smallint check (lose_slot in (1, 2)),
  updated_at  timestamptz not null default now()
);

create index if not exists tournament_matches_activity_idx
  on public.tournament_matches (activity_id, round, seq);

-- Before a change: stamp the time, and when a match is finished without a
-- winner, the winner is whoever won more games.
create or replace function public.tournament_match_before()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  g jsonb;
  a int := 0;
  b int := 0;
begin
  new.updated_at := now();
  if new.status = 'done' and new.winner is null then
    for g in select * from jsonb_array_elements(new.games) loop
      if (g ->> 0)::int > (g ->> 1)::int then a := a + 1;
      elsif (g ->> 1)::int > (g ->> 0)::int then b := b + 1;
      end if;
    end loop;
    if a > b then new.winner := 1; elsif b > a then new.winner := 2; end if;
  end if;
  if new.status <> 'done' then
    new.winner := null;
  end if;
  return new;
end;
$$;

drop trigger if exists tournament_match_before on public.tournament_matches;
create trigger tournament_match_before
  before insert or update on public.tournament_matches
  for each row execute function public.tournament_match_before();

-- After a result: put the winner and the loser into their next matches.
-- A name already there is only replaced when it was this match's old result.
create or replace function public.tournament_match_after()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  w_name text; w_club text; l_name text; l_club text;
  ow_name text; ol_name text;
begin
  if new.winner is null then return null; end if;
  if tg_op = 'UPDATE' and new.winner is not distinct from old.winner
     and new.p1 is not distinct from old.p1 and new.p2 is not distinct from old.p2 then
    return null;
  end if;

  if new.winner = 1 then
    w_name := new.p1; w_club := new.p1_club; l_name := new.p2; l_club := new.p2_club;
  else
    w_name := new.p2; w_club := new.p2_club; l_name := new.p1; l_club := new.p1_club;
  end if;
  if tg_op = 'UPDATE' and old.winner is not null then
    ow_name := case when old.winner = 1 then old.p1 else old.p2 end;
    ol_name := case when old.winner = 1 then old.p2 else old.p1 end;
  end if;

  if new.win_to is not null then
    if new.win_slot = 1 then
      update public.tournament_matches set p1 = w_name, p1_club = w_club
      where id = new.win_to and (p1 is null or p1 = ow_name or p1 = l_name);
    else
      update public.tournament_matches set p2 = w_name, p2_club = w_club
      where id = new.win_to and (p2 is null or p2 = ow_name or p2 = l_name);
    end if;
  end if;
  if new.lose_to is not null then
    if new.lose_slot = 1 then
      update public.tournament_matches set p1 = l_name, p1_club = l_club
      where id = new.lose_to and (p1 is null or p1 = ol_name or p1 = w_name);
    else
      update public.tournament_matches set p2 = l_name, p2_club = l_club
      where id = new.lose_to and (p2 is null or p2 = ol_name or p2 = w_name);
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists tournament_match_after on public.tournament_matches;
create trigger tournament_match_after
  after insert or update on public.tournament_matches
  for each row execute function public.tournament_match_after();

-- create_activity learns the new type: tournament {event, venue, draw_name, player, source_url}.
create or replace function public.create_activity(
  p_type text, p_name text, p_starts_on date default null, p_ends_on date default null,
  p_details jsonb default '{}'::jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  d jsonb := coalesce(p_details, '{}'::jsonb);
begin
  if not public.is_admin() then
    raise exception 'only an admin can do this' using errcode = '42501';
  end if;

  insert into public.activities (type, name, starts_on, ends_on)
  values (p_type, trim(p_name), p_starts_on, p_ends_on)
  returning id into v_id;

  if p_type = 'trip' then
    insert into public.trip_details (activity_id, destination, notes)
    values (v_id, nullif(trim(d ->> 'destination'), ''), nullif(trim(d ->> 'notes'), ''));
  elsif p_type = 'learning_path' then
    insert into public.learning_path_details (activity_id, subject)
    values (v_id, coalesce(nullif(trim(d ->> 'subject'), ''), trim(p_name)));
  elsif p_type = 'tournament' then
    insert into public.tournament_details (activity_id, event, venue, draw_name, player, source_url)
    values (v_id, nullif(trim(d ->> 'event'), ''), nullif(trim(d ->> 'venue'), ''),
            nullif(trim(d ->> 'draw_name'), ''), nullif(trim(d ->> 'player'), ''),
            nullif(trim(d ->> 'source_url'), ''));
  end if;

  return v_id;
end;
$$;

-- Row level security: the admin does everything; people on the activity read it.
alter table public.tournament_details enable row level security;
alter table public.tournament_matches enable row level security;

drop policy if exists "tournament_details: admin all" on public.tournament_details;
create policy "tournament_details: admin all" on public.tournament_details
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "tournament_details: members read own" on public.tournament_details;
create policy "tournament_details: members read own" on public.tournament_details
  for select to authenticated
  using (public.can_open_activity(activity_id));

drop policy if exists "tournament_matches: admin all" on public.tournament_matches;
create policy "tournament_matches: admin all" on public.tournament_matches
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "tournament_matches: members read own" on public.tournament_matches;
create policy "tournament_matches: members read own" on public.tournament_matches
  for select to authenticated
  using (public.can_open_activity(activity_id));

revoke all on public.tournament_details, public.tournament_matches from anon, authenticated;
grant select, insert, update, delete on public.tournament_details, public.tournament_matches to authenticated;

revoke execute on function public.tournament_match_before(), public.tournament_match_after()
  from public, anon, authenticated;
revoke execute on function public.create_activity(text, text, date, date, jsonb) from public, anon;
grant execute on function public.create_activity(text, text, date, date, jsonb) to authenticated;
