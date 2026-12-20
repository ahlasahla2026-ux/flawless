-- flawless 0028: anyone on the trip may delete a file that came by email (run after 0027).
--
-- Files the edge function trip-mail kept from a forwarded email have no person who
-- added them, so until now only the admin could delete them. Now everyone on the trip
-- can, like the files they added themselves:
--   * public.trip_files: the delete rule also allows rows with source 'email';
--   * storage (bucket trip-files): the delete rule also allows files with no owner,
--     which are the ones trip-mail stored with the service role.
-- Still only within a trip the person may open. Safe to run again.

drop policy if exists "trip_files: owner or admin deletes" on public.trip_files;
create policy "trip_files: owner or admin deletes" on public.trip_files
  for delete to authenticated
  using (public.can_open_activity(activity_id)
         and (added_by = auth.uid() or source = 'email' or public.is_admin()));

drop policy if exists "trip-files: owner or admin deletes" on storage.objects;
create policy "trip-files: owner or admin deletes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'trip-files'
         and public.trip_file_activity(name) is not null
         and public.can_open_activity(public.trip_file_activity(name))
         and (owner_id = auth.uid()::text or owner_id is null or public.is_admin()));
