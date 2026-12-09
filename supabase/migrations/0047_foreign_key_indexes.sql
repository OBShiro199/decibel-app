-- 0047: indexes for foreign keys the app filters or deletes by.
--
-- Measured on the local test stack (apps/web/tests/perf/baseline.mjs, 20,000 people in 2,000 companies):
-- the Companies tab, which asks for each company's people count, took 2.9 s because people.tenant_company_id
-- had no index, so every count scanned the workspace's people. The company page's people list and deleting a
-- company (which clears people.tenant_company_id and deletes its notes and activities) did the same.
-- calls.list_id is read by the Lists page and the call log's list filter, and cleared when a list is deleted.
--
-- The tables are small in production today, so plain (non-concurrent) builds take well under a second.
-- Safe to run more than once.

create index if not exists people_tenant_company_idx on public.people (tenant_company_id) where tenant_company_id is not null;
create index if not exists notes_tenant_company_idx on public.notes (tenant_company_id) where tenant_company_id is not null;
create index if not exists activities_tenant_company_idx on public.activities (tenant_company_id) where tenant_company_id is not null;
create index if not exists calls_list_idx on public.calls (list_id) where list_id is not null;
