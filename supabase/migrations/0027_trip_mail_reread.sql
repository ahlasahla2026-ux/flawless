-- flawless 0027: read a forwarded confirmation again (run after 0026).
--
-- The edge function trip-mail now also reads the text inside an email's PDFs
-- (a Booking.com confirmation often has its dates and hotel only there). For an
-- email that came in before that, or that wasn't placed, someone on the trip taps
-- "Read the emails again" and the function reads its stored files once more.
--
--   * trip_mail_reread_data(mail): run as the signed-in person; only someone who
--     may open the trip gets the email's trip, plan and stored files.
--   * trip_mail_place(mail, reading): service role only; records the new reading
--     and moves the email's files to the item it found, except files someone has
--     already moved by hand.
--
-- Additive: two functions, no table changes. Safe to run again.

create or replace function public.trip_mail_reread_data(p_mail uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'mail_id', m.id, 'activity_id', m.activity_id, 'subject', m.subject, 'plan_id', m.plan_id,
    'trip', jsonb_build_object('starts_on', a.starts_on, 'ends_on', a.ends_on),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'day', p.day, 'at', p.at, 'title', p.title, 'place', p.place) order by p.day, p.at)
      from public.trip_plan p where p.activity_id = m.activity_id), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object('path', f.path, 'mime', f.mime) order by f.created_at)
      from public.trip_files f where f.mail_id = m.id), '[]'::jsonb))
  from public.trip_mail m
  join public.activities a on a.id = m.activity_id
  where m.id = p_mail and public.can_open_activity(m.activity_id);
$$;

-- p_reading: {kind, booking_ref, dates[], plan_id, note}
create or replace function public.trip_mail_place(p_mail uuid, p_reading jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_mail public.trip_mail;
  v_plan uuid := nullif(p_reading ->> 'plan_id', '')::uuid;
  v_moved integer;
begin
  select * into v_mail from public.trip_mail where id = p_mail;
  if not found then
    return null;
  end if;
  if v_plan is not null and not exists (
       select 1 from public.trip_plan where id = v_plan and activity_id = v_mail.activity_id) then
    v_plan := null;
  end if;
  update public.trip_mail set
    kind = coalesce(nullif(p_reading ->> 'kind', ''), kind),
    booking_ref = coalesce(left(nullif(p_reading ->> 'booking_ref', ''), 40), booking_ref),
    dates = coalesce((select array_agg(x::date) from jsonb_array_elements_text(p_reading -> 'dates') x), dates),
    plan_id = coalesce(v_plan, plan_id),
    matched = (coalesce(v_plan, plan_id) is not null),
    note = left(p_reading ->> 'note', 300)
  where id = p_mail;
  -- Files still where the email first put them follow it; ones moved by hand stay.
  update public.trip_files set plan_id = v_plan
  where mail_id = p_mail and v_plan is not null and plan_id is not distinct from v_mail.plan_id;
  get diagnostics v_moved = row_count;
  return jsonb_build_object(
    'placed_on', (select title from public.trip_plan where id = coalesce(v_plan, v_mail.plan_id)),
    'moved', v_moved);
end;
$$;

revoke execute on function public.trip_mail_reread_data(uuid), public.trip_mail_place(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.trip_mail_reread_data(uuid) to authenticated;
grant execute on function public.trip_mail_place(uuid, jsonb) to service_role;
