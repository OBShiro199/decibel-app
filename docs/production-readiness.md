# Production readiness: performance and tests (December 2026)

Everything here ran on a **local** Supabase stack with 300,000 made-up leads, plus fake Typesense, Blitz and storage servers.
No live paid API was called, and nothing was written to the production database.

## How to run it

    bash apps/web/tests/local/start.sh       # local stack on ports 58321/58322, seeded with 300k fake leads
    pnpm test:prod                           # every suite below, about 1 minute
    pnpm --filter @decibels/web perf:local   # timings
    bash apps/web/tests/local/start.sh stop

## Performance, before and after

Timings are medians on a laptop, with the cache warm. Production runs on Micro compute, so expect it to be slower.

| What | Before | After | Why |
|---|---|---|---|
| Companies tab (2,000 companies, 20,000 people, with people counts) | **2,477 ms** | **24 ms** | Migration 0047 indexes `people.tenant_company_id` (also notes, activities and `calls.list_id`). Measured by dropping and re-adding only these indexes. |
| People tab (1,000 of 20,000) | 34 ms | 32 ms | Already fine. |
| leads_by_ids, 500 ids | 34 ms | — | Already fine. |
| Fallback search, 3 filters / free text | 3 ms / 93 ms | — | Already fine. |
| count_leads | 4 ms | — | Already fine. |
| Reveal 100 leads | 48 ms | — | Already fine. |
| Export view | ~370k rows/s | — | Already fine. |
| CSV import (import-csv function) | 10,000 rows in ~0.85 s (~12k rows/s) | — | Already fine. |
| Typesense loader | 300,000 rows in ~10 s into a fake | — | Already fine. |
| 40 lead-search pages at once | ~390 ms in total | — | Already fine. |

The first baseline run showed other numbers falling as well (leads_by_ids from 58 to 2 ms, for example). That was the cache warming up, not a fix. The Companies tab is the only real speed fix.

## The tests: 88 checks in 5 suites, all passing

### Edge Functions (Deno), `supabase/functions/_tests/`

**lead-search** (11 steps)
1. It returns a page of results.
2. Paging goes forward with no repeats.
3. Typesense answering 503 gives a plain "search failed" message, not a crash.
4. A single failed call is retried and the search succeeds.
5. If Typesense hangs, the user gets an answer within 2.5 s.
6. Typesense being unreachable is handled.
7. A bad request gets a 400.
8. Reveal flags are scoped to each workspace (account isolation).
9. Hostile filter values can't add their own Typesense filters.
10. Page sizes are clamped.
11. 40 searches at once all succeed.

**import-csv** (8 steps)
1. 10,000 rows go into a workspace that already has 1,500 people: 8,400 are imported and 1,600 skipped as duplicates.
2. A re-run adds nobody.
3. A finished import can't be run again.
4. Three simultaneous runs give exactly one import (the other two get "already being imported").
5. Another workspace's file is refused.
6. A broken CSV fails cleanly.
7. Row and size limits are enforced.
8. A missing file marks the import failed, and a retry works once the file exists.

### Blitz US importer (Python), `scripts/tests/` (4 tests)
1. Failures injected on every side (Blitz, Supabase, timeouts) leave no duplicate rows.
2. A re-run adds nobody.
3. A crash while saving the state file keeps the old one intact.
4. When the database is down, the importer stops safely instead of guessing.

### Typesense loader (Python), `search/typesense/tests/` (7 tests)
1. A 300k rebuild survives Typesense outages.
2. Too many refused leads means the search is never switched to the new collection.
3. A few refused leads are allowed.
4. A crash drops the half-built collection.
5. The memory guard works.
6. Running in place twice is safe.
7. Argument guards and a hostile ids file are handled.

### Database suite (Node), `apps/web/tests/db-suite.mjs` (44 checks)
- **Concurrent reveals**: the same lead revealed at once is charged once.
- **Credit stampede**: parallel spends never go below zero or double-charge.
- **Isolation**: across 20+ tables, a user can't read or write another workspace's data, and the raw lead tables are closed to app users.
- **Export correctness**: values are right, and the CSV is formula-safe.
- **Bad input**: hostile strings, a mobile shared by two leads, and a mobile already imported.
- **Volume**: deep paging at 300k leads.

### End to end (Node), `apps/web/tests/e2e-main-flow.mjs` (14 checks)
1. Sign up, which creates a workspace with 5,000 credits.
2. Search.
3. Reveal 10 leads into a list.
4. Search shows them as revealed.
5. Import a 51-row CSV: 50 are imported, 1 skipped.
6. Add a DNC number.
7. Dialling that number is blocked.
8. Export 60 rows.
9. The audit log has the entries.
10. Exactly 10 credits were spent.

### Proof the tests catch real bugs
Each new test was also run against the old code:
- import-csv: 6 of 8 steps fail.
- lead-search: 4 of 11 steps fail.
- Blitz: the old importer saved 153 rows for 103 people (50 duplicates).
- Loader: 3 of 7 tests fail.
- The shared-mobile reveal failed with a duplicate-key error before 0050.

## What was fixed

- **0047**: missing foreign-key indexes. This is the Companies tab fix above.
- **import-csv**:
  - Two runs of the same import at once could import twice. It now claims the import atomically, and a run stuck for 15 minutes can be retried.
  - Only the first 1,000 existing people were checked for duplicates. It now checks all of them.
  - Lookup errors were silently ignored. They now fail the import.
  - A file path from another workspace was accepted. It is now refused, and 0048 also blocks it in the database.
- **lead-search**: adds an 8 s timeout and one retry, and gives a plain error instead of hanging or crashing.
- **twilio-numbers**: the proof-of-address path must be in the workspace's own folder.
- **Phone numbers**: `+44 (0)20 …` is now read correctly.
- **0049**: data_list and google_businesses are locked to the server only. This is now recorded in a migration.
- **0050**: revealing a lead whose mobile the workspace already has no longer fails the whole batch. It links to the existing person at no charge.
- **CSV exports**: cells that a spreadsheet would run as formulas are made plain text, and Excel now reads accented names correctly.
- **Blitz importer**:
  - A timeout after the database had already saved the rows caused duplicates. It now checks before retrying.
  - The state file is saved safely.
  - Blitz rate limits are respected.
- **Typesense loader**:
  - It retries brief outages.
  - It never switches search to a collection that has too many refused leads.
  - It drops a half-built collection.

## Checks run

- **Types**: tsc passes for the web app on a clean set of files. The local `.next-build` folder is out of date and causes type errors that CI won't see.
- **deno check**: passes for every function and test.
- **Production build**: passes.
- **Lint**: not run. The repo has no ESLint config, so `next lint` only asks to create one.
- **Formatting**: not run. No formatter is configured; the code follows the existing style by hand.

## What was NOT tested

- **Browser UI**: none of these tests click through pages; the end-to-end test drives the same API calls the app makes.
- **Real services**: the real Typesense, Blitz, Twilio, Stripe, Resend, enrich.so, Provero and AI-Ark were never called.
- **Other functions**: the Twilio, Stripe, email, visitor-track, lead-enrich, tps and tools functions have no new tests.
- **Production speed**: local timings don't reflect production's Micro compute or disk speed.
- **Long filters, not fixed**: the Postgres fallback count fails on a 100,000-character filter, with "index row too large" in search_count_queue. That is an error rather than wrong data, and Typesense is the main search path.
- **TPS export, not changed**: there is no formula escaping, because it echoes the user's own uploaded file.
- **Blitz re-run cost**: re-running Blitz re-looks-up (and pays again for) people who have an email but no mobile.
- **Suggested**: add a unique index on `us_data_list.linkedin_url` once the existing duplicates are removed.
- **Profile foreign keys**: foreign keys on profile columns are still unindexed. Deletes there are rare.

## To go live (not done; needs you)

1. Apply migrations 0047–0050 to production with `supabase db push`.
   - 0048 is NOT VALID, so it checks only new rows and finishes instantly.
2. Deploy the lead-search, import-csv and twilio-numbers functions.
3. Copy the updated `load-leads.py`, `blitz-us-leads.py` and `scrape-blitz.py` to the search server.
4. Nothing has been pushed to GitHub yet.
