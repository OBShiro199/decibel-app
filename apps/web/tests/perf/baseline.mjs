#!/usr/bin/env node
// Performance probe for the local test stack (tests/local/start.sh). Times, as a signed-in user, the
// database work behind the main flows on a realistic volume, and prints a table:
//   - a Leads page's rows (leads_by_ids: what lead-search returns after Typesense), 20 / 100 / 500 ids
//   - the Postgres fallback search and count
//   - revealing 100 leads (credits, ledger, people rows)
//   - the People and Companies tabs of a workspace with 20,000 people and 2,000 companies
//   - the export view the search server streams (rows per second)
// Only local; nothing is sent anywhere else. Writes JSON to tests/perf/last-run.json for comparison.
//
//   LOCAL_SUPABASE_WORKDIR=... node tests/perf/baseline.mjs [label]
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { admin, leadId, runCleanup, sql, timed, user, workspace } from '../lib/local.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const label = process.argv[2] ?? 'run';
const out = [];
const row = (name, t, note = '') => {
  out.push({ name, median_ms: Math.round(t.median), p95_ms: Math.round(t.p95), note });
  console.log(`${name.padEnd(52)} ${String(Math.round(t.median)).padStart(6)} ms  p95 ${String(Math.round(t.p95)).padStart(6)} ms  ${note}`);
};
const must = (r) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

async function main() {
  const total = Number(sql('select count(*) from public.data_list'));
  console.log(`\n${label}: ${total.toLocaleString()} leads in the local data_list\n`);
  const u = await user('perf');
  const ws = await workspace(u, 'Perf');

  for (const n of [20, 100, 500]) {
    const t = await timed((i) => {
      const ids = Array.from({ length: n }, (_, k) => leadId(1 + ((i * 7919 + k * 104729) % total)));
      return u.client.rpc('leads_by_ids', { p_workspace_id: ws, p_ids: ids }).then(must);
    });
    row(`leads_by_ids ${n} ids`, t, `${t.last.length} rows`);
  }

  const filters = { seniorities: ['Director'], countries: ['United Kingdom'], hasMobile: true };
  row('search_leads (fallback) 3 filters, 20 rows', await timed(() => u.client.rpc('search_leads', { p_workspace_id: ws, p_filters: filters, p_limit: 20, p_offset: 0 }).then(must)));
  row('search_leads (fallback) text q, 20 rows', await timed(() => u.client.rpc('search_leads', { p_workspace_id: ws, p_filters: { q: '%director%' }, p_limit: 20, p_offset: 0 }).then(must)));
  row('count_leads (fallback) 3 filters', await timed(() => u.client.rpc('count_leads', { p_workspace_id: ws, p_filters: filters }).then(must)));

  row('reveal_leads 100 new leads', await timed((i) => {
    const ids = Array.from({ length: 100 }, (_, k) => leadId(200_000 + i * 100 + k));
    return u.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: ids }).then(must);
  }, 5));

  // a big workspace: 20,000 people across 2,000 companies, inserted directly (fixture, not under test)
  sql(`insert into public.tenant_companies (workspace_id, name) select '${ws}', 'Perf company ' || g from generate_series(1, 2000) g;
       insert into public.people (workspace_id, first_name, last_name, email, tenant_company_id, created_at)
       select '${ws}', 'P' || g, 'Q' || g, 'p' || g || '@perf.test',
              (select id from public.tenant_companies where workspace_id = '${ws}' and name = 'Perf company ' || (1 + g % 2000)),
              now() - (g || ' seconds')::interval
         from generate_series(1, 20000) g;
       analyze public.people; analyze public.tenant_companies;`);
  const PERSON_SELECT = '*, company:tenant_companies(id,name,domain)';
  row('People tab (1,000 newest of 20,000)', await timed(() => u.client.from('people').select(PERSON_SELECT).eq('workspace_id', ws).order('created_at', { ascending: false }).limit(1000).then(must)));
  row('Companies tab (1,000 with people counts)', await timed(() => u.client.from('tenant_companies').select('*, people(count)').eq('workspace_id', ws).order('name').limit(1000).then(must)));

  // the export view the search server reads (no contact details), streamed like load-leads.py does
  const exp = await timed(() => Promise.resolve(sql('copy (select * from search_export.leads_us) to stdout with csv').length), 3);
  row('export view leads_us, full stream', exp, `${Math.round(total / (exp.median / 1000)).toLocaleString()} rows/s`);

  const file = join(here, 'last-run.json');
  const prev = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  writeFileSync(file, JSON.stringify({ ...prev, [label]: { at: new Date().toISOString(), leads: total, rows: out } }, null, 2));
  void admin;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(runCleanup);
