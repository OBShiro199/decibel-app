// import-csv against the local database and storage: a 10,000-row file, re-runs, two calls at once, another
// workspace's file, a missing file and malformed CSV.
//   cd supabase/functions && deno test -A _tests/import-csv.test.ts
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { admin, post, runCleanup, sql, user, workspace, type TestUser } from './local.ts';

const { handler } = await import('../import-csv/handler.ts');
const URL_ = 'http://local/import-csv';

async function upload(ws: string, csv: string): Promise<string> {
  const path = `${ws}/${crypto.randomUUID()}.csv`;
  const { error } = await admin.storage.from('imports').upload(path, new Blob([csv], { type: 'text/csv' }));
  if (error) throw error;
  return path;
}
async function newImport(u: TestUser, ws: string, path: string, extra: Record<string, unknown> = {}) {
  const map = { 'First name': 'first_name', 'Last name': 'last_name', Email: 'email', Mobile: 'mobile', Company: 'company', 'Full name': 'full_name' };
  const { data, error } = await u.client
    .from('imports')
    .insert({ workspace_id: ws, user_id: u.id, storage_path: path, filename: 'test.csv', status: 'mapping', column_map: map, ...extra })
    .select('id')
    .single();
  if (error) throw error;
  return data.id as string;
}
const run = (u: TestUser, id: string) => handler(post(URL_, u.token, { import_id: id }));
const count = async (ws: string) => Number(await sql(`select count(*) from public.people where workspace_id = '${ws}'`));
const dupes = async (ws: string) =>
  Number(await sql(`select count(*) from (select lower(email) from public.people where workspace_id = '${ws}' and email is not null group by 1 having count(*) > 1) d`));

const header = 'First name,Last name,Email,Mobile,Company\n';
const bigCsv = (from: number, to: number) => {
  let s = header;
  for (let n = from; n <= to; n++) s += `Ann${n},Lee${n},imp${n}@volume.test,,Co ${n % 300}\n`;
  return s;
};

Deno.test({
  name: 'import-csv: volume, idempotent re-runs, concurrency, isolation, bad input, missing file',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const a = await user('imp-a');
    const b = await user('imp-b');
    const wsA = await workspace(a, 'Import A');
    const wsB = await workspace(b, 'Import B');
    try {
      // 1,500 people already in the workspace: more than one PostgREST page (1,000), the old dedupe's blind spot
      await sql(`insert into public.people (workspace_id, first_name, email)
                 select '${wsA}', 'Old' || g, 'imp' || g || '@volume.test' from generate_series(1, 1500) g`);

      let path = '';
      await t.step('10,000-row file into a workspace with 1,500 people: everyone new once, nobody twice', async () => {
        // rows 1..9,900 plus 100 repeats of rows inside the file
        let csv = bigCsv(1, 9900);
        for (let n = 5000; n < 5100; n++) csv += `Ann${n},Lee${n},IMP${n}@volume.test,,Co 1\n`;
        path = await upload(wsA, csv);
        const id = await newImport(a, wsA, path);
        const t0 = performance.now();
        const res = await run(a, id);
        const secs = (performance.now() - t0) / 1000;
        const body = await res.json();
        assertEquals(res.status, 200, JSON.stringify(body));
        assertEquals(body.imported, 9900 - 1500);
        assertEquals(body.skipped, 1500 + 100);
        assertEquals(await count(wsA), 9900);
        assertEquals(await dupes(wsA), 0, 'no email twice in the workspace');
        assertEquals(Number(await sql(`select count(*) from public.tenant_companies where workspace_id = '${wsA}'`)), 300, 'companies created once each');
        const imp = (await sql(`select status || ',' || imported_count || ',' || skipped_count from public.imports where id = '${id}'`));
        assertEquals(imp, `completed,8400,1600`);
        console.log(`    10,000 rows imported in ${secs.toFixed(1)} s (${Math.round(10000 / secs)} rows/s)`);
      });

      await t.step('the same file again (a second import): nothing new, nothing doubled', async () => {
        const res = await run(a, await newImport(a, wsA, path));
        const body = await res.json();
        assertEquals(body.imported, 0);
        assertEquals(await count(wsA), 9900);
        assertEquals(await dupes(wsA), 0);
      });

      await t.step('a finished import called again returns its result without running again', async () => {
        const id = await newImport(a, wsA, await upload(wsA, bigCsv(20001, 20010)));
        assertEquals((await (await run(a, id)).json()).imported, 10);
        const again = await (await run(a, id)).json();
        assertEquals(again.imported, 10);
        assertEquals(await count(wsA), 9910);
      });

      await t.step('two calls for one import at the same moment: one runs, the other is told it is running', async () => {
        const id = await newImport(a, wsA, await upload(wsA, bigCsv(30001, 32000)));
        const [r1, r2, r3] = await Promise.all([run(a, id), run(a, id), run(a, id)]);
        const statuses = [r1.status, r2.status, r3.status].sort();
        assertEquals(statuses.filter((s) => s === 200).length, 1, `statuses ${statuses}`);
        assertEquals(statuses.filter((s) => s === 409).length, 2);
        assertEquals(await count(wsA), 9910 + 2000);
        assertEquals(await dupes(wsA), 0);
      });

      await t.step("isolation: another workspace's file can't be imported, by path or by import id", async () => {
        const secret = await upload(wsA, header + 'Secret,Person,secret@a.test,,A Ltd\n');
        // the database refuses an imports row that points outside the workspace's own folder (0048)
        const bad = await b.client.from('imports').insert({ workspace_id: wsB, user_id: b.id, storage_path: secret, filename: 'x.csv', column_map: {} });
        assert(bad.error, 'insert with a foreign path must fail');
        const sneaky = await b.client.from('imports').insert({ workspace_id: wsB, user_id: b.id, storage_path: `${wsB}/../${secret}`, filename: 'x.csv', column_map: {} });
        assert(sneaky.error, 'a ../ path must fail');
        // a row written before the constraint (simulated with the service role) is refused by the function
        await sql(`alter table public.imports drop constraint imports_storage_path_own_folder`);
        try {
          const { data } = await admin.from('imports').insert({ workspace_id: wsB, user_id: b.id, storage_path: secret, filename: 'x.csv', status: 'mapping', column_map: { Email: 'email', 'First name': 'first_name' } }).select('id').single();
          assertEquals((await run(b, data!.id)).status, 403);
        } finally {
          await sql(`alter table public.imports add constraint imports_storage_path_own_folder
                     check (storage_path like workspace_id::text || '/%' and position('/../' in '/' || storage_path || '/') = 0) not valid`);
        }
        // and B can't run A's import
        const idA = await newImport(a, wsA, secret);
        assertEquals((await run(b, idA)).status, 403);
        assertEquals(Number(await sql(`select count(*) from public.people where workspace_id = '${wsB}'`)), 0, 'nothing reached workspace B');
      });

      await t.step('malformed and awkward CSV: BOM, CRLF, quotes, blank lines, bad emails and phones, DNC', async () => {
        await sql(`insert into public.dnc_entries (workspace_id, e164, reason) values ('${wsB}', '+447700900111', 'test')`);
        const csv = '﻿' + 'First name,Last name,Email,Mobile,Company,Full name\r\n' +
          '"Mary ""Mo""",O\'Neil,mary@edge.test,,"Smith, Jones & Co",\r\n' +
          '\r\n' +
          ',,,,,\r\n' +
          'NoContact,Person,not-an-email,12,Acme,\r\n' +
          'Dnc,Blocked,,07700 900111,Acme,\r\n' +
          'Mob,Ile,,+44 (0)7700 900222,Acme,\r\n' +
          'Trunk,Only,,(0)7700 900333,Acme,\r\n' +
          ',,full@edge.test,,,"Jean  Paul Sartre"\r\n' +
          '"Multi\nLine",Name,multi@edge.test,,"Line\r\nBreak Ltd",\r\n' +
          '<script>alert(1)</script>,x,xss@edge.test,,=HYPERLINK("evil"),';
        const res = await run(b, await newImport(b, wsB, await upload(wsB, csv)));
        const body = await res.json();
        assertEquals(res.status, 200, JSON.stringify(body));
        assertEquals(body.dnc_skipped, 1);
        const rows = (await sql(`select first_name || '|' || last_name || '|' || coalesce(email,'') || '|' || coalesce(mobile_e164,'') from public.people where workspace_id = '${wsB}' order by first_name`)).split('\n');
        assert(rows.includes('Mary "Mo"|O\'Neil|mary@edge.test|'), rows.join('\n'));
        assert(rows.includes('Jean|Paul Sartre|full@edge.test|'), 'full name split');
        assert(rows.some((r) => r.startsWith('Mob|') && r.endsWith('|+447700900222')), '+44 (0)… normalised');
        assert(rows.some((r) => r.startsWith('Trunk|') && r.endsWith('|+447700900333')), '(0)… without a country code stays UK');
        assertEquals(await sql(`select count(*) from public.people where workspace_id = '${wsB}' and first_name = E'Multi\\nLine'`), '1', 'quoted line break kept inside the field');
        assert(!rows.some((r) => r.startsWith('NoContact')), 'no valid email or mobile: skipped');
        assert(!rows.some((r) => r.startsWith('Dnc')), 'DNC number: skipped');
        assertEquals(await count(wsB), 6, "Mary, Jean, Mob, Trunk, Multi and the script-named row");
        assertEquals(await sql(`select name from public.tenant_companies where workspace_id = '${wsB}' and name like 'Smith%'`), 'Smith, Jones & Co');
      });

      await t.step('limits and empty files fail with a plain reason and leave the workspace untouched', async () => {
        const before = await count(wsB);
        const tooBig = await run(b, await newImport(b, wsB, await upload(wsB, bigCsv(1, 10001))));
        assertEquals(tooBig.status, 422);
        assertEquals((await tooBig.json()).error, 'files are limited to 10,000 rows');
        const empty = await run(b, await newImport(b, wsB, await upload(wsB, header)));
        assertEquals((await empty.json()).error, 'the file has no data rows');
        assertEquals(await count(wsB), before);
      });

      await t.step('storage failure (file missing): marked failed, and a retry once the file exists succeeds', async () => {
        const path = `${wsB}/${crypto.randomUUID()}.csv`;
        const id = await newImport(b, wsB, path);
        const res = await run(b, id);
        assertEquals(res.status, 422);
        assertEquals(await sql(`select status from public.imports where id = '${id}'`), 'failed');
        await admin.storage.from('imports').upload(path, new Blob([header + 'Late,File,late@edge.test,,\n']));
        const again = await run(b, id);
        assertEquals((await again.json()).imported, 1);
        assertEquals(await sql(`select status || ',' || coalesce(error, '-') from public.imports where id = '${id}'`), 'completed,-');
      });
    } finally {
      await runCleanup();
    }
  },
});
