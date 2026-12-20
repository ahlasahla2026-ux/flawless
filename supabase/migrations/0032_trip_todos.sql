-- flawless 0032: a To-do list on each trip (run after 0031).
--
-- Things to do before or during the trip ("book the Ghibli museum", "buy a SIM card"),
-- each optionally with a due date and the plan item it's about.
--
-- What it adds:
--   * public.trip_todos: one row per to-do. Everyone on the trip sees the list; planners
--     (and the admin) add, change, tick and delete (0029). A row remembers who added it,
--     whether it came from the trip chat, and who ticked it and when.
--   * public.trip_todo_add_from_chat(trip, user, todos): for the edge function trip-ask
--     only (service role), so "add X to our to-do list" in the chat adds it. It checks
--     that the person is still a planner on that trip, and adds at most 5 at a time.
--   * public.trip_ask_context(trip) (0030) now also lists the trip's to-dos, so the chat
--     can answer "what's left to do?".
--
-- Safe to run again.

create table if not exists public.trip_todos (
  id          uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.activities (id) on delete cascade,
  title       text not null check (char_length(btrim(title)) between 1 and 200),
  notes       text check (char_length(notes) <= 1000),
  due_on      date,
  plan_id     uuid references public.trip_plan (id) on delete set null,
  done        boolean not null default false,
  done_at     timestamptz,
  done_by     uuid references auth.users (id) on delete set null,
  source      text not null default 'person' check (source in ('person', 'chat')),
  added_by    uuid references auth.users (id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);

create index if not exists trip_todos_trip_idx on public.trip_todos (activity_id, done, due_on);

-- Only on a trip; an item from the same trip; ticking records who and when.
create or replace function public.trip_todos_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.activities a where a.id = new.activity_id and a.type = 'trip') then
    raise exception 'To-dos can only be added to a trip' using errcode = '22023';
  end if;
  if new.plan_id is not null and not exists (
       select 1 from public.trip_plan p where p.id = new.plan_id and p.activity_id = new.activity_id) then
    new.plan_id := null;
  end if;
  if tg_op = 'UPDATE' then
    new.activity_id := old.activity_id;
    new.source := old.source;
    new.added_by := old.added_by;
    new.created_at := old.created_at;
    if new.done is distinct from old.done then
      new.done_at := case when new.done then now() end;
      new.done_by := case when new.done then auth.uid() end;
    else
      new.done_at := old.done_at;
      new.done_by := old.done_by;
    end if;
  elsif new.done then
    new.done_at := now();
    new.done_by := auth.uid();
  end if;
  new.title := btrim(new.title);
  return new;
end;
$$;

drop trigger if exists trip_todos_check on public.trip_todos;
create trigger trip_todos_check
  before insert or update on public.trip_todos
  for each row execute function public.trip_todos_check();

alter table public.trip_todos enable row level security;

drop policy if exists "trip_todos: trip reads" on public.trip_todos;
create policy "trip_todos: trip reads" on public.trip_todos
  for select to authenticated
  using (public.can_open_activity(activity_id));

drop policy if exists "trip_todos: planners add" on public.trip_todos;
create policy "trip_todos: planners add" on public.trip_todos
  for insert to authenticated
  with check (public.can_plan_trip(activity_id) and added_by = auth.uid() and source = 'person');

drop policy if exists "trip_todos: planners change" on public.trip_todos;
create policy "trip_todos: planners change" on public.trip_todos
  for update to authenticated
  using (public.can_plan_trip(activity_id))
  with check (public.can_plan_trip(activity_id));

drop policy if exists "trip_todos: planners delete" on public.trip_todos;
create policy "trip_todos: planners delete" on public.trip_todos
  for delete to authenticated
  using (public.can_plan_trip(activity_id));

revoke all on public.trip_todos from anon, authenticated;
grant select, delete on public.trip_todos to authenticated;
grant insert (activity_id, title, notes, due_on, plan_id, done) on public.trip_todos to authenticated;
grant update (title, notes, due_on, plan_id, done) on public.trip_todos to authenticated;

-- ---------------------------------------------------------------------------
-- From the trip chat (edge function trip-ask, service role only)
-- ---------------------------------------------------------------------------

-- p_todos: [{title, due_on ("YYYY-MM-DD" or ""), plan_id (or "")}]. Returns the rows added.
create or replace function public.trip_todo_add_from_chat(p_trip uuid, p_user uuid, p_todos jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  t jsonb;
  v_row public.trip_todos;
  v_added jsonb := '[]'::jsonb;
  v_due date;
  v_plan uuid;
begin
  -- Still a planner (or the admin) on this trip.
  if not (exists (select 1 from public.flawless_admins ad join auth.users u on lower(u.email) = ad.email
                  where u.id = p_user)
          or exists (select 1 from public.activity_members am
                     join public.members m on m.user_id = am.user_id and m.status = 'approved'
                     where am.activity_id = p_trip and am.user_id = p_user and am.role = 'planner')) then
    return v_added;
  end if;
  for t in select * from jsonb_array_elements(coalesce(p_todos, '[]'::jsonb)) limit 5 loop
    continue when char_length(btrim(coalesce(t ->> 'title', ''))) not between 1 and 200;
    v_due := case when (t ->> 'due_on') ~ '^\d{4}-\d{2}-\d{2}$' then (t ->> 'due_on')::date end;
    v_plan := case when (t ->> 'plan_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then (t ->> 'plan_id')::uuid end;
    insert into public.trip_todos (activity_id, title, due_on, plan_id, source, added_by)
    values (p_trip, t ->> 'title', v_due, v_plan, 'chat', p_user)
    returning * into v_row;
    v_added := v_added || jsonb_build_array(jsonb_build_object(
      'id', v_row.id, 'title', v_row.title, 'due_on', v_row.due_on, 'plan_id', v_row.plan_id));
  end loop;
  return v_added;
end;
$$;

revoke execute on function public.trip_todos_check() from public, anon, authenticated;
revoke execute on function public.trip_todo_add_from_chat(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.trip_todo_add_from_chat(uuid, uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- The chat sees the to-do list too (same as 0030, plus "todos")
-- ---------------------------------------------------------------------------

create or replace function public.trip_ask_context(p_trip uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'trip', jsonb_build_object(
      'name', a.name, 'starts_on', a.starts_on, 'ends_on', a.ends_on,
      'destination', d.destination, 'notes', d.notes, 'languages', to_jsonb(d.languages)),
    'plan', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'day', p.day, 'at', to_char(p.at, 'HH24:MI'), 'title', p.title,
        'place', p.place, 'notes', p.notes) order by p.day nulls last, p.at nulls first, p.created_at)
      from public.trip_plan p where p.activity_id = a.id), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object(
        'id', f.id, 'plan_id', f.plan_id, 'path', f.path, 'name', f.name, 'mime', f.mime,
        'label', f.label, 'show_as', f.show_as, 'source', f.source,
        'mail', case when m.id is null then null else jsonb_build_object(
          'subject', m.subject, 'kind', m.kind, 'dates', to_jsonb(m.dates), 'note', m.note) end,
        'text', t.text, 'has_text', t.file_id is not null) order by f.created_at)
      from public.trip_files f
      left join public.trip_mail m on m.id = f.mail_id
      left join public.trip_file_text t on t.file_id = f.id
      where f.activity_id = a.id), '[]'::jsonb),
    'todos', coalesce((select jsonb_agg(jsonb_build_object(
        'title', td.title, 'due_on', td.due_on, 'plan_id', td.plan_id, 'done', td.done)
        order by td.done, td.due_on nulls last, td.created_at)
      from public.trip_todos td where td.activity_id = a.id), '[]'::jsonb))
  from public.activities a
  left join public.trip_details d on d.activity_id = a.id
  where a.id = p_trip and a.type = 'trip';
$$;
