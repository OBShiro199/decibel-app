#!/usr/bin/env node
// End-to-end test of the main user flow, over HTTP, against the local stack only:
//   sign up -> workspace with welcome credits -> search Leads (the real lead-search function, a fake Typesense)
//   -> reveal 10 into a call list -> search again shows them revealed -> import the team's own CSV into the
//   same list (the real import-csv function) -> mark one number do-not-call -> the dialler check blocks it
//   -> export the list as CSV -> the books balance.
// The browser UI itself is not driven; every request is the one the app makes.
//
//   LOCAL_SUPABASE_WORKDIR=... node tests/e2e-main-flow.mjs
import { createClient } from '@supabase/supabase-js';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { admin, KEYS, LOCAL_API, onCleanup, opts, runCleanup, sql, suite } from './lib/local.mjs';
import { toCsv } from '../lib/csv.ts';

const here = dirname(fileURLToPath(import.meta.url));
const { check, report } = suite('End-to-end: the main user flow (local)');
const steps = [];
const step = async (name, fn) => {
  const t = performance.now();
  const out = await fn();
  steps.push(`${name.padEnd(46)} ${String(Math.round(performance.now() - t)).padStart(5)} ms`);
  return out;
};
const must = (r) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const crc = (s) => crc32(Buffer.from(s)) & 0x7fffffff;

// ---- a fake Typesense that answers from the local data the way the real one would for these filters -------
const directorsUk = sql(`select string_agg(contact_id::text, ',' order by contact_id) from (select contact_id from public.lead_search
                         where seniority = 'Director' and country = 'United Kingdom' and has_mobile order by contact_id limit 200) s`).split(',');
const tsCalls = [];
const ts = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  tsCalls.push(u.searchParams.get('filter_by'));
  const offset = Number(u.searchParams.get('offset'));
  const limit = Number(u.searchParams.get('limit'));
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ found: directorsUk.length, hits: directorsUk.slice(offset, offset + limit).map((id) => ({ document: { id } })) }));
});
await new Promise((r) => ts.listen(0, '127.0.0.1', r));
onCleanup(() => new Promise((r) => ts.close(r)));

// ---- the real Edge Functions, served by Deno --------------------------------------------------------------
const fnDir = join(here, '..', '..', '..', 'supabase', 'functions');
const deno = spawn('deno', ['run', '-A', '--no-check', '_tests/serve-local.ts'], {
  cwd: fnDir,
  env: { ...process.env, PORT: '0', SUPABASE_URL: LOCAL_API, SUPABASE_ANON_KEY: KEYS.anon, SUPABASE_SERVICE_ROLE_KEY: KEYS.service, TYPESENSE_URL: `http://127.0.0.1:${ts.address().port}`, TYPESENSE_API_KEY: 'fake' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
onCleanup(() => deno.kill());
const fnPort = await new Promise((resolve, reject) => {
  deno.stdout.on('data', (b) => {
    const m = String(b).match(/listening (\d+)/);
    if (m) resolve(Number(m[1]));
  });
  deno.on('exit', (c) => reject(new Error(`functions exited ${c}`)));
});
const fn = (name, token, body) =>
  fetch(`http://127.0.0.1:${fnPort}/functions/v1/${name}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

async function main() {
  // 1. sign up and sign in, as the signup page does
  const email = `e2e-${randomBytes(4).toString('hex')}@example.test`;
  const password = randomBytes(18).toString('base64url') + '1';
  const db = createClient(LOCAL_API, KEYS.anon, opts);
  const signup = await step('sign up', () => db.auth.signUp({ email, password, options: { data: { full_name: 'Erin Example' } } }));
  check('sign up creates the account', !signup.error && !!signup.data.user, signup.error?.message);
  onCleanup(() => admin.auth.admin.deleteUser(signup.data.user.id));
  const session = (await db.auth.signInWithPassword({ email, password })).data.session;
  const token = session.access_token;

  // 2. the workspace
  const ws = await step('create workspace', async () => must(await db.rpc('create_workspace', { p_name: 'Erin Ltd', p_slug: `erin-${randomBytes(3).toString('hex')}` })));
  onCleanup(() => admin.from('workspaces').delete().eq('id', ws.id));
  const credits0 = must(await db.from('workspaces').select('credit_balance').eq('id', ws.id).single()).credit_balance;
  check('a new workspace starts with the welcome credits', credits0 === 5000, String(credits0));

  // 3. search: UK directors with a mobile, first page of 20
  const filters = { seniorities: ['Director'], countries: ['United Kingdom'], hasMobile: true };
  const page1 = await step('search Leads (first page)', () => fn('lead-search', token, { workspace_id: ws.id, filters, limit: 20 }));
  check('search returns 20 rows and the exact total', page1.status === 200 && page1.body.rows.length === 20 && page1.body.count.n === directorsUk.length, JSON.stringify(page1.body).slice(0, 120));
  check('the filters reach Typesense hashed as the loader stores them', tsCalls[0]?.includes(`seniority_h:=[${crc('Director')}]`) && tsCalls[0]?.includes(`country_h:=[${crc('United Kingdom')}]`) && tsCalls[0]?.includes('has_mobile:=true'), tsCalls[0]);
  check('rows match what was searched for and are masked', page1.body.rows.every((r) => r.seniority_level === 'Director' && r.contact_country === 'United Kingdom' && r.has_mobile && r.mobile.includes('•') && !r.person_id));

  // 4. reveal 10 into a new call list, as "Start the dialler" does
  const list = must(await db.from('lists').insert({ workspace_id: ws.id, name: 'Call list 1', owner_id: signup.data.user.id }).select('id').single());
  const pick = page1.body.rows.slice(0, 10).map((r) => r.lead_id);
  const revealed = await step('reveal 10 into a list', async () => must(await db.rpc('reveal_leads', { p_workspace_id: ws.id, p_lead_ids: pick, p_list_id: list.id })));
  check('10 people revealed with real numbers', revealed.length === 10 && revealed.every((p) => /^\+447700\d{6}$/.test(p.mobile_e164)));

  // 5. the same search shows them revealed
  const page1b = await fn('lead-search', token, { workspace_id: ws.id, filters, limit: 20 });
  const shown = page1b.body.rows.filter((r) => r.person_id);
  check('searching again shows exactly those 10 as revealed, with their numbers', shown.length === 10 && shown.every((r) => pick.includes(r.lead_id) && /^\+44/.test(r.mobile)));

  // 6. import the team's own CSV into the same list; one row repeats a revealed number
  let csv = 'First name,Last name,Email,Mobile,Company\n';
  for (let i = 1; i <= 50; i++) csv += `Own${i},Contact,own${i}@erin.test,,Erin Client ${i % 5}\n`;
  csv += `Dupe,Person,,${revealed[0].mobile_e164},Somewhere\n`;
  const path = `${ws.id}/${randomBytes(8).toString('hex')}.csv`;
  must(await db.storage.from('imports').upload(path, new Blob([csv], { type: 'text/csv' })));
  const imp = must(await db.from('imports').insert({ workspace_id: ws.id, user_id: signup.data.user.id, storage_path: path, filename: 'own.csv', status: 'mapping', list_id: list.id, column_map: { 'First name': 'first_name', 'Last name': 'last_name', Email: 'email', Mobile: 'mobile', Company: 'company' } }).select('id').single());
  const imported = await step('import a 51-row CSV into the list', () => fn('import-csv', token, { import_id: imp.id }));
  check('the import adds 50 and skips the number already revealed', imported.status === 200 && imported.body.imported === 50 && imported.body.skipped === 1, JSON.stringify(imported.body));
  const members = must(await db.from('list_members').select('person_id', { count: 'exact' }).eq('list_id', list.id));
  check('the list holds the 10 revealed and the 50 imported', members.length === 60);

  // 7. one number goes on the DNC list: the dialler refuses it, search flags it
  must(await db.rpc('dnc_add', { p_workspace_id: ws.id, p_numbers: [revealed[1].mobile_e164], p_reason: 'asked not to be called', p_source: 'manual' }));
  const [blocked] = must(await db.rpc('can_dial', { p_workspace_id: ws.id, p_person_id: revealed[1].id }));
  const [ok] = must(await db.rpc('can_dial', { p_workspace_id: ws.id, p_person_id: revealed[2].id }));
  check('the dialler blocks the DNC number and allows the others', blocked.allowed === false && ok.allowed === true, `${blocked.reason} / ${ok.reason}`);
  const page1c = await fn('lead-search', token, { workspace_id: ws.id, filters, limit: 20 });
  check('search flags the DNC lead', page1c.body.rows.filter((r) => r.on_dnc).map((r) => r.lead_id).join() === pick[1]);

  // 8. export the list as the People page does, and log it
  const people = await step('export the 60-person list', async () =>
    must(await db.from('list_members').select('person:people(first_name,last_name,email,mobile_e164,job_title,do_not_call)').eq('list_id', list.id)).map((m) => m.person));
  const out = toCsv(people.map((p) => ({ 'First name': p.first_name, 'Last name': p.last_name, Email: p.email, Mobile: p.mobile_e164, Title: p.job_title, 'Do not call': p.do_not_call })));
  must(await db.rpc('log_audit', { p_workspace_id: ws.id, p_action: 'export.people', p_payload: { rows: people.length } }));
  const lines = out.split('\n');
  check('the export has a header and 60 rows, numbers intact, the DNC person marked', lines.length === 61 && out.includes(revealed[0].mobile_e164) && people.filter((p) => p.do_not_call).length === 1);
  check('the export is recorded in the audit log', Number(sql(`select count(*) from public.audit_log where workspace_id = '${ws.id}' and action = 'export.people'`)) === 1);

  // 9. the books balance
  const credits1 = must(await db.from('workspaces').select('credit_balance').eq('id', ws.id).single()).credit_balance;
  const charges = Number(sql(`select count(*) from public.credit_transactions where workspace_id = '${ws.id}' and reason = 'reveal'`));
  check('10 reveals cost exactly 10 credits; searching, importing and exporting cost nothing', credits0 - credits1 === 10 && charges === 10, `${credits0} -> ${credits1}`);
}

try {
  await main();
} catch (e) {
  check('the flow ran to the end', false, e.message);
} finally {
  await runCleanup();
  console.log('\nTimings');
  for (const s of steps) console.log(`  ${s}`);
  process.exitCode = report() ? 1 : 0;
}
