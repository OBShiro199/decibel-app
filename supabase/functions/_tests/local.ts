// Helpers for the Edge Function tests. They run the real handlers in-process against the LOCAL Supabase
// stack (apps/web/tests/local/start.sh) and fake outside services; any other address is refused, so these
// tests can never touch production or a paid API.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const API = Deno.env.get('LOCAL_SUPABASE_URL') ?? 'http://127.0.0.1:58321';
export const DB = Deno.env.get('LOCAL_DB_URL') ?? 'postgresql://postgres:postgres@127.0.0.1:58322/postgres';
if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(API) || !/@(127\.0\.0\.1|localhost)[:/]/.test(DB)) {
  throw new Error('Refusing to run: the test database must be local.');
}

async function localKeys(): Promise<{ anon: string; service: string }> {
  const anon = Deno.env.get('LOCAL_ANON_KEY');
  const service = Deno.env.get('LOCAL_SERVICE_KEY');
  if (anon && service) return { anon, service };
  const workdir = Deno.env.get('LOCAL_SUPABASE_WORKDIR');
  if (!workdir) throw new Error('Set LOCAL_SUPABASE_WORKDIR (printed by apps/web/tests/local/start.sh).');
  const out = await new Deno.Command('supabase', { args: ['status', '--workdir', workdir, '-o', 'json'], stderr: 'null' }).output();
  const j = JSON.parse(new TextDecoder().decode(out.stdout));
  return { anon: j.ANON_KEY, service: j.SERVICE_ROLE_KEY };
}
export const KEYS = await localKeys();

// the handlers read these when their module loads, so they are set before any handler is imported
Deno.env.set('SUPABASE_URL', API);
Deno.env.set('SUPABASE_ANON_KEY', KEYS.anon);
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', KEYS.service);

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
export const admin: SupabaseClient = createClient(API, KEYS.service, opts);

export async function sql(query: string): Promise<string> {
  const out = await new Deno.Command('psql', { args: ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', DB, '-c', query] }).output();
  if (!out.success) throw new Error(new TextDecoder().decode(out.stderr));
  return new TextDecoder().decode(out.stdout).trim();
}

const rand = () => crypto.randomUUID().slice(0, 8);
export const cleanup: (() => PromiseLike<unknown>)[] = [];
export async function runCleanup() {
  for (const fn of cleanup.splice(0).reverse()) await Promise.resolve(fn()).catch(() => {});
}

export interface TestUser {
  id: string;
  token: string;
  client: SupabaseClient;
}
export async function user(tag: string): Promise<TestUser> {
  const email = `${tag}-${rand()}@example.test`;
  const password = crypto.randomUUID() + 'A1';
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: tag } });
  if (error) throw error;
  cleanup.push(() => admin.auth.admin.deleteUser(data.user.id));
  const client = createClient(API, KEYS.anon, opts);
  const { data: s, error: se } = await client.auth.signInWithPassword({ email, password });
  if (se) throw se;
  return { id: data.user.id, token: s.session!.access_token, client };
}
export async function workspace(u: TestUser, name = 'Test'): Promise<string> {
  const { data, error } = await u.client.rpc('create_workspace', { p_name: name, p_slug: `t-${rand()}` });
  if (error) throw error;
  cleanup.push(() => admin.from('workspaces').delete().eq('id', data.id));
  return data.id as string;
}

/** lead ids of the volume fixture (seed-volume.sql numbers them 1..N) */
export const leadId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export const post = (url: string, token: string | null, body: unknown) =>
  new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

/** a fake HTTP service on a free local port; `handle` decides each answer */
export function fakeServer(handle: (req: Request) => Response | Promise<Response>) {
  const ac = new AbortController();
  const server = Deno.serve({ port: 0, hostname: '127.0.0.1', signal: ac.signal, onListen: () => {} }, handle);
  const { port } = server.addr as Deno.NetAddr;
  return { url: `http://127.0.0.1:${port}`, close: async () => { ac.abort(); await server.finished; } };
}
