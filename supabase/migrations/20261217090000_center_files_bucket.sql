-- Private file storage for center files (Child Care Compass).
--
-- One private bucket holds every center's uploads under <center id>/<file id>/<name>.
-- Nobody reads it directly: there are no storage policies, so the anon and
-- authenticated roles get nothing. The API uses the service key to hand out
-- one-time upload links and five-minute download links, after checking that the
-- person may see the file.
--
-- After applying this, set COMPASS_FILES_BUCKET=center-files in the hosting
-- environment and redeploy. Until then, files up to 3 MB are kept inline.

insert into storage.buckets (id, name, public, file_size_limit)
values ('center-files', 'center-files', false, 26214400)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;
