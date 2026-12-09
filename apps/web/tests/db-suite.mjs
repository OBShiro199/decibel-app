#!/usr/bin/env node
// Production-readiness suite for the database, run as real signed-in users over the API against the LOCAL stack
// (tests/local/start.sh) with 300,000 fictional leads. Each section is one intensive test:
//   1. concurrent reveals: many people revealing overlapping leads at once are charged once per lead
//   2. the credit limit under a stampede: never below zero, never more reveals than credits
//   3. account isolation: every table with account data, read/write/update/delete from another account
//   4. export and search correctness: rows, masking, the search export views and the CSV writer
//   5. bad and hostile input to every search and reveal function
//   6. volume: 500-lead pages and reveals, deep paging with no gaps or repeats
// Prints counts and timings only. Exits 1 on any failure.
//
//   LOCAL_SUPABASE_WORKDIR=... node tests/db-suite.mjs
import { admin, leadId, runCleanup, sql, suite, timed, user, workspace } from './lib/local.mjs';
import { csvCell, toCsv } from '../lib/csv.ts';

const { check, report } = suite('Database production-readiness suite (local)');
const must = (r) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const TOTAL = Number(sql('select count(*) from public.data_list'));
const addMember = (ws, uid, role = 'member') => sql(`insert into public.workspace_members (workspace_id, user_id, role) values ('${ws}', '${uid}', '${role}') on conflict do nothing`);
const balance = (ws) => Number(sql(`select credit_balance from public.workspaces where id = '${ws}'`));
/** set a workspace's credits the only allowed way: a ledger adjustment */
const setCredits = (ws, n) =>
  sql(`insert into public.credit_transactions (workspace_id, delta, reason, note)
       select id, ${n} - credit_balance, 'admin_adjustment', 'test' from public.workspaces where id = '${ws}' and credit_balance <> ${n}`);

async function concurrentReveals() {
  const owner = await user('race-owner');
  const ws = await workspace(owner, 'Race');
  const members = [owner];
  for (let i = 0; i < 3; i++) {
    const m = await user(`race-m${i}`);
    addMember(ws, m.id);
    members.push(m);
  }
  const start = balance(ws);
  // 24 calls at once, 4 people, overlapping windows of 60 leads over 300 distinct leads
  const calls = Array.from({ length: 24 }, (_, i) => {
    const from = 100_000 + ((i * 37) % 240);
    return members[i % 4].client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: Array.from({ length: 60 }, (_, k) => leadId(from + k)) });
  });
  const t0 = performance.now();
  const res = await Promise.all(calls);
  const took = performance.now() - t0;
  const errors = res.filter((r) => r.error).map((r) => r.error.message);
  const distinct = Number(sql(`select count(distinct x) from (select 100000 + ((g * 37) % 240) + k x from generate_series(0, 23) g, generate_series(0, 59) k) s`));
  const people = Number(sql(`select count(*) from public.people where workspace_id = '${ws}' and source_lead_id is not null`));
  const ledger = Number(sql(`select count(*) from public.credit_transactions where workspace_id = '${ws}' and reason = 'reveal'`));
  const ledgerDistinct = Number(sql(`select count(distinct reference_id) from public.credit_transactions where workspace_id = '${ws}' and reason = 'reveal'`));
  check('1 concurrency: 24 overlapping reveals at once all succeed', !errors.length, errors[0] ?? `${Math.round(took)} ms`);
  check('1 concurrency: one person per lead', people === distinct, `${people} people for ${distinct} leads`);
  check('1 concurrency: charged once per lead', ledger === distinct && ledgerDistinct === distinct, `${ledger} charges`);
  check('1 concurrency: balance moved by exactly the charges', start - balance(ws) === distinct, `${start} -> ${balance(ws)}`);
  const every = res.every((r) => !r.error && r.data.length === 60 && r.data.every((p) => p.workspace_id === ws));
  check('1 concurrency: every caller gets all 60 people back, free when already revealed', every);
}

async function creditStampede() {
  const owner = await user('stamp');
  const ws = await workspace(owner, 'Stampede');
  setCredits(ws, 10);
  // 30 single-lead reveals of different leads at once with 10 credits
  const res = await Promise.all(Array.from({ length: 30 }, (_, i) => owner.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: [leadId(150_000 + i)] })));
  const ok = res.filter((r) => !r.error).length;
  const refused = res.filter((r) => r.error && /insufficient_credits/.test(r.error.message)).length;
  check('2 credit limit: exactly 10 of 30 simultaneous reveals succeed with 10 credits', ok === 10 && refused === 20, `${ok} ok, ${refused} refused`);
  check('2 credit limit: balance ends at 0, never below', balance(ws) === 0, String(balance(ws)));
  check('2 credit limit: people match charges', Number(sql(`select count(*) from public.people where workspace_id = '${ws}'`)) === 10);
  // a 500-lead reveal with too few credits changes nothing at all
  setCredits(ws, 499);
  const big = await owner.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: Array.from({ length: 500 }, (_, i) => leadId(160_000 + i)) });
  check('2 credit limit: 500 leads with 499 credits is refused whole', !!big.error && balance(ws) === 499 && Number(sql(`select count(*) from public.people where workspace_id = '${ws}'`)) === 10, big.error?.message.slice(0, 60));
}

async function isolation() {
  const a = await user('iso-a');
  const b = await user('iso-b');
  const wsA = await workspace(a, 'Iso A');
  const wsB = await workspace(b, 'Iso B');
  must(await a.client.rpc('reveal_leads', { p_workspace_id: wsA, p_lead_ids: [leadId(170_001), leadId(170_002)] }));
  const pA = sql(`select id from public.people where workspace_id = '${wsA}' limit 1`);
  // one row of A's in every table that holds account data
  sql(`
    insert into public.lists (workspace_id, name, owner_id) values ('${wsA}', 'A list', '${a.id}');
    insert into public.list_members (list_id, person_id, workspace_id) select id, '${pA}', '${wsA}' from public.lists where workspace_id = '${wsA}';
    insert into public.notes (workspace_id, person_id, body) values ('${wsA}', '${pA}', 'private note');
    insert into public.tasks (workspace_id, person_id, title) values ('${wsA}', '${pA}', 'private task');
    insert into public.calls (workspace_id, person_id, to_e164) values ('${wsA}', '${pA}', '+447700900001');
    insert into public.dnc_entries (workspace_id, e164) values ('${wsA}', '+447700900002');
    insert into public.imports (workspace_id, storage_path, filename) values ('${wsA}', '${wsA}/x.csv', 'x.csv');
    insert into public.saved_searches (workspace_id, user_id, name) values ('${wsA}', '${a.id}', 'S');
    insert into public.dialler_sessions (workspace_id, user_id, source, label) values ('${wsA}', '${a.id}', 'list', 'L');
    insert into public.visitor_sites (workspace_id, domain) values ('${wsA}', 'a-site.test');
    insert into public.visitor_companies (site_id, workspace_id, domain) select id, '${wsA}', 'visitor.test' from public.visitor_sites where workspace_id = '${wsA}';
    insert into public.visitor_hits (site_id, workspace_id, ip) select id, '${wsA}', '192.0.2.1' from public.visitor_sites where workspace_id = '${wsA}';
    insert into public.tps_jobs (workspace_id, file_name, headers, phone_column) values ('${wsA}', 'f.csv', '["Phone"]', 0);
    insert into public.tps_job_rows (job_id, workspace_id, row_no, cells, kind) select id, '${wsA}', 1, '["07700900003"]', 'uk' from public.tps_jobs where workspace_id = '${wsA}';
    insert into public.tps_job_numbers (job_id, workspace_id, e164) select id, '${wsA}', '+447700900003' from public.tps_jobs where workspace_id = '${wsA}';
    insert into public.invitations (workspace_id, email, invited_by) values ('${wsA}', 'guest@a.test', '${a.id}');
    insert into public.usage_reports (workspace_id, day, seconds) values ('${wsA}', current_date, 60);
  `);
  const tables = sql(`select c.relname from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'workspace_id'
                       where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' order by 1`).split('\n');
  const noRls = sql(`select string_agg(c.relname, ', ') from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'workspace_id'
                     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not c.relrowsecurity`);
  check('3 isolation: every table with a workspace_id has row level security on', !noRls, noRls);
  const lockedOpen = sql(`select string_agg(relname, ', ') from pg_class where relname in ('data_list','us_data_list','google_businesses')
                          and (not relrowsecurity or has_table_privilege('authenticated', oid, 'select'))`);
  check('3 isolation: the lead tables (with contact details) are not readable by signed-in users', !lockedOpen, lockedOpen);

  let seen = 0;
  const leaks = [];
  const writes = [];
  for (const t of tables) {
    const hasA = Number(sql(`select count(*) from public.${t} where workspace_id = '${wsA}'`));
    if (!hasA) continue;
    seen++;
    const r = await b.client.from(t).select('*').eq('workspace_id', wsA).limit(5);
    if (!r.error && r.data.length) leaks.push(t);
    const upd = await b.client.from(t).update({ workspace_id: wsB }).eq('workspace_id', wsA).select();
    const del = await b.client.from(t).delete().eq('workspace_id', wsA).select();
    if ((!upd.error && upd.data?.length) || (!del.error && del.data?.length)) writes.push(t);
    if (Number(sql(`select count(*) from public.${t} where workspace_id = '${wsA}'`)) !== hasA) writes.push(`${t} (changed)`);
  }
  check(`3 isolation: another account reads nothing of A's in ${seen} tables`, !leaks.length && seen >= 20, leaks.join(', ') || `${seen} tables`);
  check("3 isolation: another account can't change or delete A's rows", !writes.length, writes.join(', '));
  const ins = await b.client.from('people').insert({ workspace_id: wsA, first_name: 'Planted' });
  const insList = await b.client.from('lists').insert({ workspace_id: wsA, name: 'Planted', owner_id: b.id });
  check("3 isolation: another account can't add rows to A", !!ins.error && !!insList.error);
  const rpcs = await Promise.all([
    b.client.rpc('leads_by_ids', { p_workspace_id: wsA, p_ids: [leadId(1)] }),
    b.client.rpc('reveal_leads', { p_workspace_id: wsA, p_lead_ids: [leadId(2)] }),
    b.client.rpc('search_leads', { p_workspace_id: wsA, p_filters: {}, p_limit: 5, p_offset: 0 }),
    b.client.rpc('count_leads', { p_workspace_id: wsA, p_filters: {} }),
    b.client.rpc('admin_export_leads', { p_workspace_id: wsB, p_ids: [leadId(3)] }),
  ]);
  check("3 isolation: A's workspace refuses B in every search, reveal and export function", rpcs.every((r) => r.error && /forbidden/.test(r.error.message)), rpcs.map((r) => r.error?.message ?? 'allowed').join(' / '));
  const direct = await b.client.from('data_list').select('mobile_phone').limit(1);
  check('3 isolation: no one reads lead phone numbers straight from data_list', !!direct.error || !direct.data.length, direct.error?.message.slice(0, 50));
  const anon = (await import('@supabase/supabase-js')).createClient(process.env.LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:58321', (await import('./lib/local.mjs')).KEYS.anon, { auth: { persistSession: false } });
  const anonReads = await Promise.all(['people', 'workspaces', 'credit_transactions', 'data_list', 'us_data_list'].map((t) => anon.from(t).select('*').limit(1)));
  check('3 isolation: signed-out visitors read nothing', anonReads.every((r) => r.error || !r.data.length));
}

async function exportCorrectness() {
  const u = await user('exp');
  const ws = await workspace(u, 'Export');
  // 1) leads_by_ids matches the raw rows field by field, masked until revealed
  const ids = Array.from({ length: 500 }, (_, k) => leadId(1 + ((k * 7907) % TOTAL)));
  const rows = must(await u.client.rpc('leads_by_ids', { p_workspace_id: ws, p_ids: ids }));
  const raw = new Map(
    JSON.parse(sql(`select coalesce(json_agg(d), '[]') from public.data_list d where contact_id = any(array[${ids.map((i) => `'${i}'`).join(',')}]::uuid[])`)).map((d) => [d.contact_id, d]),
  );
  let mismatches = 0;
  let leaked = 0;
  for (const r of rows) {
    const d = raw.get(r.lead_id);
    if (!d || r.full_name !== d.full_name || r.current_title !== d.current_title || r.company_name !== (d.company_name || d.current_employer) || r.has_mobile !== !!d.mobile_phone || r.contact_country !== d.contact_country || r.company_founded !== (d.company_founded_year ? new Date(d.company_founded_year).getUTCFullYear() : null)) mismatches++;
    if ((d.mobile_phone && r.mobile && /\d{6}/.test(r.mobile.replace(/\s/g, ''))) || (d.work_email && r.email === d.work_email)) leaked++;
  }
  check('4 export: 500 rows in the order asked, each matching its source row', rows.length === 500 && rows.every((r, i) => r.lead_id === ids[i]) && !mismatches, `${mismatches} mismatches`);
  check('4 export: no mobile or email shown before a reveal', !leaked, `${leaked} unmasked`);
  const revealed = must(await u.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: ids.slice(0, 20) }));
  const after = must(await u.client.rpc('leads_by_ids', { p_workspace_id: ws, p_ids: ids.slice(0, 20) }));
  check('4 export: after a reveal the real email and number are shown, linked to the person', after.every((r, i) => r.person_id === revealed.find((p) => p.source_lead_id === r.lead_id)?.id && (!raw.get(ids[i]).work_email || r.email === raw.get(ids[i]).work_email)));
  sql(`insert into public.dnc_entries (workspace_id, e164) select '${ws}', mobile_e164 from public.people where workspace_id = '${ws}' and mobile_e164 is not null limit 1`);
  const dnc = must(await u.client.rpc('leads_by_ids', { p_workspace_id: ws, p_ids: ids.slice(0, 20) }));
  check('4 export: a number on the DNC list is flagged on its lead', dnc.filter((r) => r.on_dnc).length === 1);

  // 2) the search export views: same leads, same flags, no contact details, UK and US kept apart
  const cols = sql(`select string_agg(column_name, ',') from information_schema.columns where table_schema = 'search_export'`);
  check('4 export: the search views carry no phone numbers or emails', !/(mobile_phone|work_email|personal_emails|^email$|,email,)/.test(cols), cols.slice(0, 80));
  const agg = (src) => sql(`select count(*) || ',' || count(*) filter (where has_mobile) || ',' || count(*) filter (where has_email) || ',' || count(*) filter (where founded between 1950 and 2025) || ',' || count(distinct country) from ${src}`);
  const rawAgg = sql(`select count(*) || ',' || count(*) filter (where coalesce(mobile_phone, '') <> '') || ',' || count(*) filter (where coalesce(work_email, '') <> '') || ',' || count(*) filter (where extract(year from company_founded_year) between 1950 and 2025) || ',' || count(distinct nullif(contact_country, '')) from public.data_list where contact_id is not null`);
  check('4 export: search_export.leads matches data_list (count, mobiles, emails, founded, countries)', agg('search_export.leads') === rawAgg, `${agg('search_export.leads')} vs ${rawAgg}`);
  const overlap = Number(sql('select count(*) from search_export.leads l join search_export.leads_us u using (contact_id)'));
  const usCountry = sql(`select string_agg(distinct country, ',') from search_export.leads_us`);
  check("4 export: the US view is the US table only, never Decibel's leads", overlap === 0 && usCountry === 'United States', `${overlap} shared, countries ${usCountry}`);
  const prefixes = sql(`select count(*) from search_export.leads where has_mobile and mobile_prefix !~ '^[0-9+]{1,5}$'`);
  check('4 export: the mobile prefix is at most 5 digits (never the whole number)', prefixes === '0');

  // 3) the platform admin export: refused to customers, logged for admins
  const refused = await u.client.rpc('admin_export_leads', { p_workspace_id: ws, p_ids: ids.slice(0, 3) });
  sql(`insert into public.platform_admins (user_id) values ('${u.id}')`);
  const allowed = await u.client.rpc('admin_export_leads', { p_workspace_id: ws, p_ids: ids.slice(0, 3) });
  sql(`delete from public.platform_admins where user_id = '${u.id}'`);
  const logged = Number(sql(`select count(*) from public.audit_log where workspace_id = '${ws}' and action = 'export.leads_admin'`));
  check('4 export: the full-detail admin export is refused to customers and logged for admins', !!refused.error && !allowed.error && allowed.data.length === 3 && logged === 1);

  // 4) the CSV writer every export uses
  const evil = { name: '=HYPERLINK("http://x.test","click")', title: '@SUM(1+1)', note: '-2+3+cmd|\' /C calc\'!A0', tab: '\t=1', mobile: '+44 7700 900123', minus: '-12.5', plus: '+cmd|x', multi: 'a\r\nb', quote: 'say "hi", ok' };
  const csv = toCsv([evil]);
  const line = csv.split('\n').slice(1).join('\n');
  check('4 export: CSV cells that would run as formulas are made plain text', ["'=HYPERLINK", "'@SUM", "'-2+3", "'\t=1", "'+cmd"].every((s) => line.includes(s)), line.slice(0, 80));
  check('4 export: phone numbers and plain numbers are left exactly as they are', line.includes(',+44 7700 900123,') && line.includes(',-12.5,'));
  check('4 export: quotes, commas and line breaks are quoted', csvCell('a\r\nb') === '"a\r\nb"' && csvCell('say "hi", ok') === '"say ""hi"", ok"' && toCsv([]) === '');
}

async function badInput() {
  const u = await user('fuzz');
  const ws = await workspace(u, 'Fuzz');
  const nasty = ["'; drop table public.people; --", '%', '_', '\\', '\u0000', '😀'.repeat(500), 'a'.repeat(100_000), '$1', ')) or 1=1 --', '{"q":1}'];
  const cases = [
    ...nasty.map((v) => ({ q: v })),
    ...nasty.map((v) => ({ titles: [v, v], countries: [v], seniorities: [v] })),
    { titles: Array.from({ length: 5000 }, (_, i) => `t${i}`) },
    { employeesMin: 'abc', employeesMax: -1e12, foundedMin: { $gt: 1 }, hasMobile: 'yes' },
    { unknown_key: 1, __proto__: { x: 1 } },
    { q: null, titles: null, countries: 'United Kingdom' },
    [],
    'not an object',
  ];
  let crashes = 0;
  let slow = 0;
  const msgs = new Set();
  for (const f of cases) {
    const t0 = performance.now();
    const [s, c] = await Promise.all([
      u.client.rpc('search_leads', { p_workspace_id: ws, p_filters: f, p_limit: 20, p_offset: 0 }),
      u.client.rpc('count_leads', { p_workspace_id: ws, p_filters: f }),
    ]);
    if (performance.now() - t0 > 16_000) slow++;
    for (const r of [s, c]) {
      if (r.error) {
        msgs.add(r.error.message.slice(0, 60));
        if (/syntax error|does not exist|internal|unterminated|relation/i.test(r.error.message)) crashes++;
      }
    }
  }
  check(`5 bad input: ${cases.length} hostile filter sets never reach the SQL as code`, !crashes, [...msgs].slice(0, 3).join(' | '));
  check('5 bad input: none runs past the 15 s statement limit', !slow);
  check('5 bad input: the tables are intact afterwards', Number(sql('select count(*) from public.data_list')) === TOTAL && Number(sql(`select count(*) from public.people where workspace_id = '${ws}'`)) === 0);

  const odd = await Promise.all([
    u.client.rpc('leads_by_ids', { p_workspace_id: ws, p_ids: Array.from({ length: 501 }, (_, i) => leadId(i + 1)) }),
    u.client.rpc('leads_by_ids', { p_workspace_id: ws, p_ids: ['not-a-uuid'] }),
    u.client.rpc('leads_by_ids', { p_workspace_id: ws, p_ids: [] }),
    u.client.rpc('leads_by_ids', { p_workspace_id: ws, p_ids: ['00000000-0000-0000-0000-000000000000', leadId(5), leadId(5)] }),
    u.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: Array.from({ length: 501 }, (_, i) => leadId(i + 1)) }),
    u.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: ['00000000-0000-0000-0000-000000000000'] }),
    u.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: [] }),
    u.client.rpc('search_leads', { p_workspace_id: ws, p_filters: {}, p_limit: -5, p_offset: -100 }),
    u.client.rpc('search_leads', { p_workspace_id: ws, p_filters: {}, p_limit: 1e9, p_offset: 1e9 }),
    u.client.rpc('search_leads', { p_workspace_id: null, p_filters: {} }),
  ]);
  check('5 bad input: over 500 ids is refused', /too_many/.test(odd[0].error?.message ?? '') && /too_many/.test(odd[4].error?.message ?? ''));
  check('5 bad input: a malformed id is a clean error, an empty list is empty', !!odd[1].error && !odd[2].error && odd[2].data.length === 0);
  check('5 bad input: unknown ids are left out and a repeated id comes back twice in order', !odd[3].error && odd[3].data.length === 2 && odd[3].data.every((r) => r.lead_id === leadId(5)));
  check('5 bad input: revealing an unknown lead charges nothing', /lead not found/.test(odd[5].error?.message ?? '') && !odd[6].error && Number(sql(`select count(*) from public.credit_transactions where workspace_id = '${ws}' and reason = 'reveal'`)) === 0);
  check('5 bad input: limits and offsets are clamped', !odd[7].error && odd[7].data.length >= 1 && !odd[8].error && odd[8].data.length <= 500, odd[8].error?.message);
  check('5 bad input: no workspace is forbidden, not a crash', /forbidden/.test(odd[9].error?.message ?? ''), odd[9].error?.message);

  // two leads in the source data with the same mobile (a person listed twice): revealing both must not fail the batch
  sql(`update public.data_list set mobile_phone = '+44 7700 123456' where contact_id in ('${leadId(180_001)}', '${leadId(180_002)}')`);
  try {
    const dup = await u.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: [leadId(180_000), leadId(180_001), leadId(180_002), leadId(180_003)] });
    const got = Number(sql(`select count(*) from public.people where workspace_id = '${ws}'`));
    const charged = Number(sql(`select count(*) from public.credit_transactions where workspace_id = '${ws}' and reason = 'reveal'`));
    check('5 bad input: two leads sharing a mobile reveal together without failing the others', !dup.error && got >= 3 && charged === got, dup.error?.message.slice(0, 80) ?? `${got} people, ${charged} charged`);
    // someone the customer imported themselves, then found among the leads: linked, not charged, not a failure
    const lead = leadId(180_010);
    const e164 = sql(`select public.lead_e164(mobile_phone) from public.data_list where contact_id = '${lead}'`);
    sql(`insert into public.people (workspace_id, first_name, mobile_e164, source) values ('${ws}', 'Imported', '${e164}', 'import')`);
    const before = Number(sql(`select count(*) from public.credit_transactions where workspace_id = '${ws}' and reason = 'reveal'`));
    const imp = await u.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: [lead, leadId(180_011)] });
    const linked = sql(`select first_name from public.people where workspace_id = '${ws}' and source_lead_id = '${lead}'`);
    const after = Number(sql(`select count(*) from public.credit_transactions where workspace_id = '${ws}' and reason = 'reveal'`));
    check('5 bad input: a lead whose number was already imported links to that person, uncharged', !imp.error && linked === 'Imported' && after - before === 1, imp.error?.message ?? `${after - before} charged`);
  } finally {
    sql(`update public.data_list set mobile_phone = '+44 7700 ' || lpad((n % 1000000)::text, 6, '0') from (values (180001), (180002)) v(n) where contact_id = ('00000000-0000-4000-8000-' || lpad(to_hex(n), 12, '0'))::uuid`);
  }
}

async function volume() {
  const u = await user('vol');
  const ws = await workspace(u, 'Volume');
  setCredits(ws, 100000);
  const ids = Array.from({ length: 500 }, (_, k) => leadId(200_000 + k));
  const page = await timed(() => u.client.rpc('leads_by_ids', { p_workspace_id: ws, p_ids: ids }).then(must), 5);
  check('6 volume: a 500-lead page reads in under 500 ms (median)', page.median < 500, `${Math.round(page.median)} ms`);
  const t0 = performance.now();
  const rev = must(await u.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: ids }));
  const revMs = performance.now() - t0;
  check('6 volume: revealing 500 leads at once works and takes under 5 s', rev.length === 500 && revMs < 5000, `${Math.round(revMs)} ms`);
  const again = performance.now();
  must(await u.client.rpc('reveal_leads', { p_workspace_id: ws, p_lead_ids: ids }));
  check('6 volume: revealing the same 500 again is free', balance(ws) === 100000 - 500, `${Math.round(performance.now() - again)} ms`);
  // deep paging through the fallback search: 2,000 results in pages of 100, no gaps, no repeats
  const f = { seniorities: ['Director'], countries: ['United Kingdom'] };
  const seen = [];
  for (let off = 0; off < 2000; off += 100) seen.push(...must(await u.client.rpc('search_leads', { p_workspace_id: ws, p_filters: f, p_limit: 100, p_offset: off })).map((r) => r.lead_id));
  const expect = sql(`select string_agg(contact_id::text, ',' order by contact_id) from (select contact_id from public.lead_search where seniority = 'Director' and country = 'United Kingdom' order by contact_id limit 2000) s`).split(',');
  check('6 volume: 20 pages of 100 cover the first 2,000 matches exactly once', new Set(seen).size === 2000 && [...seen].sort().join() === [...expect].sort().join(), `${new Set(seen).size} distinct`);
}

async function main() {
  console.log(`${TOTAL.toLocaleString()} leads in the local database`);
  for (const [name, fn] of [['concurrent reveals', concurrentReveals], ['credit stampede', creditStampede], ['isolation', isolation], ['export correctness', exportCorrectness], ['bad input', badInput], ['volume', volume]]) {
    try {
      await fn();
    } catch (e) {
      check(`${name} ran to the end`, false, e.message);
    }
  }
  void admin;
}

main()
  .finally(runCleanup)
  .then(() => {
    process.exitCode = report() ? 1 : 0;
  });
