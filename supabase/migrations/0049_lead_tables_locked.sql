-- 0049: data_list and google_businesses are readable only through the app's functions.
--
-- Both tables were loaded by hand and locked by hand on production (row level security on, no policies), but no
-- migration said so: a database rebuilt from migrations (a branch, a restore, the local test stack) left every
-- signed-in user able to read every lead's mobile and email straight from the table. This records the setting.
-- Where it is already in place (production), nothing changes. Browsers never read these tables directly: search,
-- rows, reveals and exports go through security-definer functions (search_leads, leads_by_ids, reveal_leads...).
-- enable row level security only changes the table's flags; it waits for running queries but rewrites nothing.

alter table public.data_list enable row level security;
revoke all on public.data_list from anon, authenticated;
grant all on public.data_list to service_role;

alter table public.google_businesses enable row level security;
revoke all on public.google_businesses from anon, authenticated;
grant all on public.google_businesses to service_role;
