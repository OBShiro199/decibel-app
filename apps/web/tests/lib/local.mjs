// Shared helpers for the production-readiness suite. Everything here talks ONLY to the local Supabase
// stack started by tests/local/start.sh (ports 58321/58322). It refuses any other address, so a test can
// never write to the production database or call a paid API by mistake.
import { createClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const LOCAL_API = process.env.LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:58321';
export const LOCAL_DB = process.env.LOCAL_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:58322/postgres';

const isLocal = (u) => /^(https?|postgres(ql)?):\/\/([^@/]*@)?(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(u);
if (!isLocal(LOCAL_API) || !isLocal(LOCAL_DB)) {
  console.error(`Refusing to run: the test database must be local (got ${LOCAL_API.replace(/\/\/.*@/, '//')}).`);
  process.exit(2);
}

// The local stack's keys are the public demo keys every `supabase start` prints; read them at run time.
function localKeys() {
  if (process.env.LOCAL_ANON_KEY && process.env.LOCAL_SERVICE_KEY) return { anon: process.env.LOCAL_ANON_KEY, service: process.env.LOCAL_SERVICE_KEY };
  const workdir = process.env.LOCAL_SUPABASE_WORKDIR;
  if (!workdir) throw new Error('Set LOCAL_SUPABASE_WORKDIR (tests/local/start.sh prints it) or LOCAL_ANON_KEY and LOCAL_SERVICE_KEY.');
  const out = JSON.parse(execFileSync('supabase', ['status', '--workdir', workdir, '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  return { anon: out.ANON_KEY, service: out.SERVICE_ROLE_KEY };
}
export const KEYS = localKeys();
export const opts = { auth: { persistSession: false, autoRefreshToken: false } };
export const admin = createClient(LOCAL_API, KEYS.service, opts);

/** psql against the local database; returns stdout (unaligned, tuples only) */
export function sql(query, { vars = {} } = {}) {
  const args = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', LOCAL_DB];
  for (const [k, v] of Object.entries(vars)) args.push('-v', `${k}=${v}`);
  args.push('-c', query);
  return execFileSync('psql', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();
}

const cleanup = [];
export const onCleanup = (fn) => cleanup.unshift(fn);
export async function runCleanup() {
  for (const fn of cleanup.splice(0)) {
    try {
      await fn();
    } catch {
      /* best effort */
    }
  }
}

/** a throwaway confirmed user, signed in; returns { client, id, email, token } */
export async function user(tag) {
  const email = `${tag}-${randomBytes(4).toString('hex')}@example.test`;
  const password = randomBytes(18).toString('base64url') + '1';
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `Test ${tag}` } });
  if (error) throw new Error(`createUser: ${error.message}`);
  onCleanup(() => admin.auth.admin.deleteUser(data.user.id));
  const client = createClient(LOCAL_API, KEYS.anon, opts);
  const { data: s, error: se } = await client.auth.signInWithPassword({ email, password });
  if (se) throw new Error(`sign in: ${se.message}`);
  return { client, id: data.user.id, email, password, token: s.session.access_token };
}

export async function workspace(u, name = 'Test workspace') {
  const { data, error } = await u.client.rpc('create_workspace', { p_name: name, p_slug: `t-${randomBytes(5).toString('hex')}` });
  if (error) throw new Error(`create_workspace: ${error.message}`);
  onCleanup(() => admin.from('workspaces').delete().eq('id', data.id));
  return data.id;
}

/** lead ids from the volume fixture (tests/local/seed-volume.sql numbers them 1..N) */
export const leadId = (n) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
export const p95 = (xs) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))];
export async function timed(fn, runs = 7) {
  const out = [];
  let last;
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    last = await fn(i);
    out.push(performance.now() - t);
  }
  return { median: median(out), p95: p95(out), last };
}

/** tiny runner: named checks, printed as a table, exit 1 on any failure */
export function suite(title) {
  const results = [];
  const check = (name, pass, detail = '') => {
    results.push({ name, pass: !!pass, detail: String(detail) });
    return !!pass;
  };
  const report = () => {
    console.log(`\n${title}`);
    for (const r of results) console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
    const failed = results.filter((r) => !r.pass).length;
    console.log(`  ${results.length - failed}/${results.length} passed`);
    return failed;
  };
  return { check, report, results };
}
