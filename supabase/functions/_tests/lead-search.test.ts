// lead-search against a fake Typesense and the local database: outages, slow answers, paging, hostile filters.
//   cd supabase/functions && deno test -A _tests/lead-search.test.ts
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { admin, cleanup, fakeServer, leadId, post, runCleanup, user, workspace } from './local.ts';

type Mode = 'ok' | 'down500' | 'flaky500' | 'hang' | 'bad400';
const fake = { mode: 'ok' as Mode, found: 1234, calls: [] as URLSearchParams[], failuresLeft: 0 };
const ts = fakeServer(async (req) => {
  const u = new URL(req.url);
  if (req.headers.get('x-typesense-api-key') !== 'test-key') return new Response('{"message":"Forbidden"}', { status: 401 });
  fake.calls.push(u.searchParams);
  if (fake.mode === 'hang') {
    await new Promise((r) => setTimeout(r, 5000));
    return new Response('{}');
  }
  if (fake.mode === 'down500' || (fake.mode === 'flaky500' && fake.failuresLeft-- > 0)) return new Response('{"message":"Not Ready"}', { status: 503 });
  if (fake.mode === 'bad400') return new Response('{"message":"Could not parse the filter query."}', { status: 400 });
  const offset = Number(u.searchParams.get('offset'));
  const limit = Number(u.searchParams.get('limit'));
  const n = Math.max(0, Math.min(limit, fake.found - offset));
  const hits = Array.from({ length: n }, (_, k) => ({ document: { id: leadId(1 + offset + k) } }));
  return Response.json({ found: fake.found, hits });
});
Deno.env.set('TYPESENSE_URL', ts.url);
Deno.env.set('TYPESENSE_API_KEY', 'test-key');
Deno.env.set('LEAD_SEARCH_TIMEOUT_MS', '400');
const { handler } = await import('../lead-search/handler.ts');
const { toTypesense } = await import('../lead-search/handler.ts');

const URL_ = 'http://local/lead-search';
const reset = (mode: Mode, found = 1234) => Object.assign(fake, { mode, found, calls: [], failuresLeft: 0 });

Deno.test({
  name: 'lead-search: outside failures, paging, isolation and hostile input',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const a = await user('ls-a');
    const b = await user('ls-b');
    const ws = await workspace(a, 'Search A');
    await workspace(b, 'Search B');
    try {
      await t.step('a full page: one Typesense request, rows from the database in Typesense order, masked', async () => {
        reset('ok');
        const res = await handler(post(URL_, a.token, { workspace_id: ws, filters: { seniorities: ['Director'] }, limit: 20 }));
        assertEquals(res.status, 200);
        const body = await res.json();
        assertEquals(body.count, { n: 1234, exact: true });
        assertEquals(body.rows.length, 20);
        assertEquals(body.rows.map((r: { lead_id: string }) => r.lead_id), Array.from({ length: 20 }, (_, k) => leadId(1 + k)));
        for (const r of body.rows) {
          assert(!r.email || r.email.startsWith('•••@'), 'emails are masked until revealed');
          assert(!r.mobile || r.mobile.includes('•'), 'mobiles are masked until revealed');
        }
        assertEquals(fake.calls.length, 1);
      });

      await t.step('big pages are fetched in 250-hit steps and stop when the results run out', async () => {
        reset('ok', 600);
        const res = await handler(post(URL_, a.token, { workspace_id: ws, filters: {}, ids_only: true, limit: 1000 }));
        const body = await res.json();
        assertEquals(body.ids.length, 600);
        assertEquals(new Set(body.ids).size, 600, 'no id twice across steps');
        assertEquals(fake.calls.map((c) => [c.get('offset'), c.get('limit')]), [['0', '250'], ['250', '250'], ['500', '250']]);
      });

      await t.step('Typesense down (503 every time): a plain 502 message after one retry', async () => {
        reset('down500');
        const res = await handler(post(URL_, a.token, { workspace_id: ws, filters: {} }));
        assertEquals(res.status, 502);
        assertEquals((await res.json()).message, 'Search is unavailable right now. Try again in a moment.');
        assertEquals(fake.calls.length, 2);
      });

      await t.step('Typesense fails once (503) then answers: the retry hides it from the user', async () => {
        reset('flaky500');
        fake.failuresLeft = 1;
        const res = await handler(post(URL_, a.token, { workspace_id: ws, filters: {}, limit: 5 }));
        assertEquals(res.status, 200);
        assertEquals((await res.json()).rows.length, 5);
      });

      await t.step('Typesense hangs: the search gives up quickly instead of hanging the page', async () => {
        reset('hang');
        const t0 = Date.now();
        const res = await handler(post(URL_, a.token, { workspace_id: ws, filters: {} }));
        const took = Date.now() - t0;
        assertEquals(res.status, 502);
        assert(took < 2500, `gave up after ${took} ms`);
      });

      await t.step('Typesense unreachable (nothing listening): 502, not a crash', async () => {
        const closed = fakeServer(() => new Response('x'));
        await closed.close();
        Deno.env.set('TYPESENSE_URL', closed.url);
        const mod = await import(`../lead-search/handler.ts?down=${Date.now()}`);
        const res = await mod.handler(post(URL_, a.token, { workspace_id: ws, filters: {} }));
        assertEquals(res.status, 502);
        Deno.env.set('TYPESENSE_URL', ts.url);
      });

      await t.step('a filter Typesense rejects (400) is not retried and gives the same plain message', async () => {
        reset('bad400');
        const res = await handler(post(URL_, a.token, { workspace_id: ws, filters: {} }));
        assertEquals(res.status, 502);
        assertEquals(fake.calls.length, 1);
      });

      await t.step('isolation: another account cannot search this workspace; no token is refused', async () => {
        reset('ok');
        assertEquals((await handler(post(URL_, b.token, { workspace_id: ws, filters: {} }))).status, 403);
        assertEquals((await handler(post(URL_, null, { workspace_id: ws, filters: {} }))).status, 401);
        assertEquals((await handler(post(URL_, 'not-a-jwt', { workspace_id: ws, filters: {} }))).status, 401);
        assertEquals(fake.calls.length, 0, 'Typesense is never asked for someone else');
      });

      await t.step('hostile filters cannot break out of the Typesense filter', () => {
        const evil = toTypesense({
          titles: ['ceo] || id:!=[x', 'a`b', 'x:y(z)'],
          companies: ['acme && has_mobile:=true'],
          countries: ['United Kingdom'],
          q: '*) || (',
          seniorities: Array.from({ length: 500 }, (_, i) => `s${i}`),
          employeesMin: 'drop table' as unknown as number,
          hasMobile: 'true' as unknown as boolean,
        });
        // every user value is either hashed to a number or stripped of the characters that mean something
        assert(!/\|\|\s*id/.test(evil.filterBy), evil.filterBy);
        assert(!evil.filterBy.includes('has_mobile:='), 'neither a string "true" nor text in a value becomes a filter');
        assert(evil.filterBy.includes('`acme has_mobile true`'), evil.filterBy);
        assert(!evil.filterBy.includes('employees'), 'a non-number minimum is ignored');
        assertEquals((evil.filterBy.match(/seniority_h:=\[([^\]]*)\]/)?.[1].split(',').length), 50, 'lists are capped at 50 values');
        assert(!/[`()|&]/.test(evil.q.replace(/^\*$/, '')), evil.q);
      });

      await t.step('bad request bodies: limits and offsets are clamped, junk JSON is a clean error', async () => {
        reset('ok', 10);
        const res = await handler(post(URL_, a.token, { workspace_id: ws, filters: 'nope', limit: 1e9, offset: -50 }));
        assertEquals(res.status, 200);
        assertEquals(fake.calls[0].get('offset'), '0');
        assertEquals(fake.calls[0].get('limit'), '250');
        const junk = await handler(new Request(URL_, { method: 'POST', headers: { authorization: `Bearer ${a.token}` }, body: '{not json' }));
        assertEquals(junk.status, 403, 'no workspace id: forbidden, not a crash');
        assertEquals((await handler(new Request(URL_, { method: 'GET' }))).status, 405);
      });

      await t.step('load: 40 searches at once all answer, each in order, under 5 s in total', async () => {
        reset('ok', 5000);
        const t0 = Date.now();
        const all = await Promise.all(Array.from({ length: 40 }, (_, i) =>
          handler(post(URL_, a.token, { workspace_id: ws, filters: {}, offset: i * 100, limit: 100 })).then((r) => r.json())));
        const took = Date.now() - t0;
        all.forEach((b, i) => assertEquals(b.rows[0].lead_id, leadId(1 + i * 100)));
        assert(took < 5000, `40 pages of 100 took ${took} ms`);
        console.log(`    40 concurrent pages of 100 rows: ${took} ms`);
      });
    } finally {
      await ts.close();
      await runCleanup();
      void admin;
      void cleanup;
    }
  },
});
