"""load-leads.py against a fake Typesense and the LOCAL database (apps/web/tests/local/start.sh), reading through
the read-only decibel_search_reader login exactly as the search server does. Covers a full 300,000-lead rebuild
through Typesense outages, refusals over and under the limit, a crash mid-load, in-place top-ups run twice, the
view/alias guard and a hostile ids file. Nothing here reaches the real search server or the hosted database.

    LOCAL_SUPABASE_WORKDIR=... python3 -m unittest discover -s search/typesense/tests -v
"""
import hashlib
import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
LOADER = os.path.join(os.path.dirname(HERE), 'load-leads.py')
LOCAL_DB = os.environ.get('LOCAL_DB_URL', 'postgresql://postgres:postgres@127.0.0.1:58322/postgres')
assert '@127.0.0.1:' in LOCAL_DB or '@localhost:' in LOCAL_DB, 'the test database must be local'
READER_PASSWORD = 'local-test-only-' + hashlib.sha1(os.urandom(8)).hexdigest()[:10]


def sql(q):
    return subprocess.run(['psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', LOCAL_DB, '-c', q],
                          capture_output=True, text=True, check=True).stdout.strip()


class Fake:
    """an in-memory Typesense: collections, aliases, JSONL imports; failures are queued per import call"""
    def __init__(self):
        self.reset()

    def reset(self):
        self.collections, self.aliases, self.imports = {}, {}, []
        self.faults = []           # per import call: None | 503 | 'reset' | 400
        self.refuse = lambda doc: False
        self.memory = 1 << 30


fake = Fake()


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, body, raw=False):
        data = body.encode() if raw else json.dumps(body).encode()
        self.send_response(code)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_any(self, method):
        if self.headers.get('x-typesense-api-key') != 'fake-ts-key':
            return self.reply(401, {'message': 'Forbidden'})
        u = urllib.parse.urlparse(self.path)
        parts = u.path.strip('/').split('/')
        n = int(self.headers.get('content-length') or 0)
        body = self.rfile.read(n) if n else b''
        if parts == ['metrics.json']:
            return self.reply(200, {'typesense_memory_active_bytes': str(fake.memory)})
        if parts[0] == 'aliases':
            if method == 'GET':
                return self.reply(200, {'collection_name': fake.aliases[parts[1]]}) if parts[1] in fake.aliases else self.reply(404, {'message': 'Not Found'})
            fake.aliases[parts[1]] = json.loads(body)['collection_name']
            return self.reply(200, {})
        if parts == ['collections'] and method == 'POST':
            schema = json.loads(body)
            if schema['name'] in fake.collections:
                return self.reply(409, {'message': 'already exists'})
            fake.collections[schema['name']] = {'docs': {}, 'fields': {f['name'] for f in schema['fields']}}
            return self.reply(201, {})
        name = parts[1]
        if name not in fake.collections:
            return self.reply(404, {'message': 'Not Found'})
        col = fake.collections[name]
        if len(parts) == 2:
            if method == 'DELETE':
                del fake.collections[name]
                return self.reply(200, {})
            return self.reply(200, {'num_documents': len(col['docs'])})
        # documents/import
        action = urllib.parse.parse_qs(u.query)['action'][0]
        fault = fake.faults.pop(0) if fake.faults else None
        fake.imports.append((name, action))
        if fault == 'reset':
            self.close_connection = True
            return self.connection.close()
        if fault in (503, 400):
            return self.reply(fault, {'message': 'Not Ready or Lagging' if fault == 503 else 'Bad JSON'})
        out = []
        for line in body.decode().splitlines():
            doc = json.loads(line)
            if fake.refuse(doc):
                out.append(json.dumps({'success': False, 'error': 'Field `employees` must be an int32.', 'document': line}))   # with spaces, as json.dumps writes it
                continue
            if action == 'emplace' and doc['id'] in col['docs']:
                col['docs'][doc['id']].update(doc)
            else:
                col['docs'][doc['id']] = doc
            out.append('{"success":true}')
        return self.reply(200, '\n'.join(out), raw=True)

    def do_GET(self):
        self.handle_any('GET')

    def do_POST(self):
        self.handle_any('POST')

    def do_PUT(self):
        self.handle_any('PUT')

    def do_DELETE(self):
        self.handle_any('DELETE')


class LoadLeads(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        srv.daemon_threads = True
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        cls.srv, cls.url = srv, f'http://127.0.0.1:{srv.server_address[1]}'
        sql(f"alter role decibel_search_reader password '{READER_PASSWORD}'")   # local stack only
        cls.tmp = tempfile.mkdtemp()
        cls.reader = os.path.join(cls.tmp, 'reader.env')
        with open(cls.reader, 'w') as f:
            f.write(f'PGHOST=127.0.0.1\nPGPORT={LOCAL_DB.rsplit(":", 1)[1].split("/")[0]}\nPGUSER=decibel_search_reader\n'
                    f'PGPASSWORD={READER_PASSWORD}\nPGDATABASE=postgres\n')
        cls.view_count = int(sql('select count(*) from search_export.leads'))

    @classmethod
    def tearDownClass(cls):
        sql('alter role decibel_search_reader password null')
        cls.srv.shutdown()

    def setUp(self):
        fake.reset()
        fake.collections['leads_old'] = {'docs': {'x': {'id': 'x'}}, 'fields': set()}
        fake.aliases['leads'] = 'leads_old'

    def load(self, *args):
        env = {**os.environ, 'TYPESENSE_LOCAL': self.url, 'TYPESENSE_API_KEY': 'fake-ts-key', 'READER_ENV_FILE': self.reader}
        t0 = time.time()
        p = subprocess.run([sys.executable, LOADER, *args], env=env, capture_output=True, text=True, timeout=900)
        return p.returncode, p.stdout + p.stderr, time.time() - t0

    def new_collections(self):
        return [c for c in fake.collections if c != 'leads_old']

    def test_1_full_rebuild_through_outages(self):
        fake.faults = [None, 503, 'reset', None, 503]
        code, out, secs = self.load()
        self.assertEqual(code, 0, out)
        live = fake.aliases['leads']
        self.assertNotEqual(live, 'leads_old')
        self.assertNotIn('leads_old', fake.collections, 'the old collection is dropped after the swap')
        docs = fake.collections[live]['docs']
        self.assertEqual(len(docs), self.view_count, 'every lead in the view, once')
        # contact details never reach the search server
        sample = list(docs.values())[:5000]
        for d in sample:
            self.assertFalse({'email', 'work_email', 'mobile', 'mobile_phone', 'personal_emails'} & d.keys())
            self.assertFalse(any('@' in str(v) for v in d.values()), d)
        # exact-match values are the crc32 numbers lead-search hashes filter values into
        uk = zlib.crc32(b'United Kingdom') & 0x7fffffff
        self.assertEqual(sum(1 for d in docs.values() if d.get('country_h') == uk),
                         int(sql("select count(*) from search_export.leads where country = 'United Kingdom'")))
        self.assertEqual(sum(1 for d in docs.values() if d['has_mobile']),
                         int(sql('select count(*) from search_export.leads where has_mobile')))
        print(f'\n    {self.view_count:,} leads loaded through 3 Typesense failures in {secs:.0f} s '
              f'({self.view_count / secs:,.0f} rows/s)', file=sys.stderr)

    def test_2_too_many_refused_keeps_the_live_collection(self):
        fake.refuse = lambda d: d['id'].endswith(('1', '7'))   # about an eighth refused
        code, out, _ = self.load('--limit', '20000')
        self.assertEqual(code, 3, out)
        self.assertIn('keeping the current collection', out)
        self.assertEqual(fake.aliases['leads'], 'leads_old', 'search keeps the complete collection')
        self.assertEqual(self.new_collections(), [], 'the incomplete collection is dropped')

    def test_3_a_few_refused_is_allowed(self):
        refused = []
        fake.refuse = lambda d: (not refused and not refused.append(d['id'])) or d['id'] in refused   # exactly one lead
        code, out, _ = self.load('--limit', '20000')
        self.assertEqual(code, 0, out)
        self.assertEqual(len(fake.collections[fake.aliases['leads']]['docs']), 19999)

    def test_4_crash_mid_load_drops_the_half_built_collection(self):
        fake.faults = [None, None, 400]   # a permanent error on the third batch
        code, out, _ = self.load('--limit', '20000')
        self.assertNotEqual(code, 0)
        self.assertEqual(fake.aliases['leads'], 'leads_old')
        self.assertEqual(self.new_collections(), [], out)

    def test_5_memory_guard_stops_and_keeps_search_up(self):
        fake.memory = 30 << 30
        code, out, _ = self.load('--limit', '120000', '--max-memory-gb', '20')
        self.assertEqual(code, 2, out)
        self.assertEqual(fake.aliases['leads'], 'leads_old')
        self.assertEqual(self.new_collections(), [])

    def test_6_in_place_twice_is_idempotent_and_keeps_app_fields(self):
        fake.collections['leads_old'] = {'docs': {}, 'fields': set()}
        code, out, _ = self.load('--in-place')
        self.assertEqual(code, 0, out)
        docs = fake.collections['leads_old']['docs']
        first = len(docs)
        some = next(iter(docs))
        docs[some]['mobile_checked'] = 10001   # written by the app's mobile finder, not by the loader
        code, out, _ = self.load('--in-place')
        self.assertEqual(code, 0, out)
        self.assertEqual(first, self.view_count)
        self.assertEqual(len(docs), first, 'a second top-up adds nobody twice')
        self.assertEqual(docs[some]['mobile_checked'], 10001, 'emplace keeps fields only the app writes')
        self.assertEqual({a for _, a in fake.imports}, {'emplace'})
        self.assertIn('0 new leads added', out)

    def test_7_guards_and_hostile_ids_file(self):
        code, out, _ = self.load('--view', 'search_export.leads_us', '--alias', 'leads')
        self.assertEqual(code, 1)
        self.assertIn('use --view search_export.leads with --alias leads', out)
        self.assertEqual(fake.imports, [], "the US view never reaches Decibel's collection")
        ids = os.path.join(self.tmp, 'ids.txt')
        with open(ids, 'w') as f:
            f.write("00000000-0000-4000-8000-000000000001\n00000000-0000-4000-8000-000000000002'); drop table data_list; --\n"
                    'not-a-uuid\n\n00000000-0000-4000-8000-000000000003\n00000000-0000-4000-8000-000000000001\n')
        fake.collections['leads_old'] = {'docs': {}, 'fields': set()}
        code, out, _ = self.load('--ids-file', ids)
        self.assertEqual(code, 0, out)
        self.assertEqual(sorted(fake.collections['leads_old']['docs']),
                         ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003'])
        self.assertEqual(sql('select count(*) > 0 from public.data_list'), 't')


if __name__ == '__main__':
    unittest.main(verbosity=2)
