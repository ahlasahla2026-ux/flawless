-- flawless 0026: the languages spoken where a trip goes (e.g. Japan: Japanese).
-- The Live translator offers them first, and listens in the first one unless the
-- person starting it picks another. The admin sets them in Edit trip.
--
-- Additive: one new column on trip_details, empty for existing trips. The
-- existing row rules on trip_details (admin changes, members read) cover it.
-- The codes are the ones the translator knows (translator-core.js LANGUAGES).

alter table public.trip_details
  add column if not exists languages text[] not null default '{}';

alter table public.trip_details drop constraint if exists trip_details_languages_ok;
alter table public.trip_details add constraint trip_details_languages_ok check (
  cardinality(languages) <= 8
  and languages <@ array['ja','ko','zh','th','vi','id','hi','ar','tr','el','ru','pl','cs','hu',
                         'fr','es','pt','it','de','nl','en']::text[]
);
