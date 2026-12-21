-- flawless 0041: links on a trip's plan items (run after 0040).
--
-- Each place or plan item opens as its own page (trip.js): where it is on the map, its
-- files and tickets, and now its links, such as the place's own website or a booking page.
--
-- What it adds:
--   * public.trip_plan.links: a list of up to 10 links, each {"url": "https://...", "label": "..."}
--     (label optional, up to 80 characters; url http or https only, up to 500 characters).
--     Everyone on the trip sees them; planners (and the admin) change them, as for the rest
--     of the item (0029).
--
-- Safe to run again.

create or replace function public.trip_links_ok(p_links jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_links) = 'array'
     and jsonb_array_length(p_links) <= 10
     and not exists (
       select 1 from jsonb_array_elements(p_links) l
       where jsonb_typeof(l) <> 'object'
          or jsonb_typeof(l->'url') is distinct from 'string'
          or (l->>'url') !~* '^https?://[^\s/$.?#][^\s]*$'
          or char_length(l->>'url') > 500
          or (l ? 'label' and jsonb_typeof(l->'label') not in ('string', 'null'))
          or char_length(coalesce(l->>'label', '')) > 80
          or exists (select 1 from jsonb_object_keys(l) k where k not in ('url', 'label')));
$$;

alter table public.trip_plan add column if not exists links jsonb not null default '[]'::jsonb;

alter table public.trip_plan drop constraint if exists trip_plan_links_ok;
alter table public.trip_plan add constraint trip_plan_links_ok check (public.trip_links_ok(links));
