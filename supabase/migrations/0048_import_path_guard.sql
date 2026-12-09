-- 0048: an import may only read a file from its own workspace's folder in the imports bucket.
--
-- import-csv downloads imports.storage_path with the service role. Members can write imports rows (RLS lets
-- them), so before this a member of one workspace could create a row naming another workspace's uploaded
-- file and have it imported into their own workspace. The function now checks the folder too; this
-- constraint stops such a row from being written at all. NOT VALID: it applies to new and changed rows and
-- does not re-check old ones (the app has always written '<workspace_id>/<uuid>.csv').

alter table public.imports drop constraint if exists imports_storage_path_own_folder;
alter table public.imports add constraint imports_storage_path_own_folder
  check (storage_path like workspace_id::text || '/%' and position('/../' in '/' || storage_path || '/') = 0) not valid;
