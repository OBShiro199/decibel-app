"""blitz-us-leads.py end to end against a fake Blitz API and the LOCAL Supabase (apps/web/tests/local/start.sh),
through a proxy that injects the failures seen in production: a batch saved but its reply lost (503 or a timeout),
a request dropped before it reached the database, Blitz 429s with Retry-After, a slice Blitz refuses (422) and a
row the table rejects. Nothing here reaches Blitz or the hosted database.

    LOCAL_SUPABASE_WORKDIR=... python3 -m unittest discover -s scripts/tests -v
"""
import http.server
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
LOCAL_API = os.environ.get('LOCAL_SUPABASE_URL', 'http://127.0.0.1:58321')
LOCAL_DB = os.environ.get('LOCAL_DB_URL', 'postgresql://postgres:postgres@127.0.0.1:58322/postgres')
assert LOCAL_API.startswith(('http://127.0.0.1', 'http://localhost')), 'the test database must be local'
TAG = 'https://www.linkedin.com/in/blitz-t-'


def service_key():
    if os.environ.get('LOCAL_SERVICE_KEY'):
        return os.environ['LOCAL_SERVICE_KEY']
    out = subprocess.run(['supabase', 'status', '--workdir', os.environ['LOCAL_SUPABASE_WORKDIR'], '-o', 'json'],
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)['SERVICE_ROLE_KEY']


def sql(q):
    return subprocess.run(['psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', LOCAL_DB, '-c', q],
                          capture_output=True, text=True, check=True).stdout.strip()


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 512   # the importer runs up to hundreds of lookups at once


def serve(handler_cls):
    srv = Server(('127.0.0.1', 0), handler_cls)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}'


# ---- fake Blitz ---------------------------------------------------------------------------------------------
PEOPLE = []   # (linkedin, has_email, has_phone, employees)
for i in range(1, 121):
    PEOPLE.append((f'{TAG}{i}', i % 10 != 0, i % 15 != 0, '99999999999' if i == 113 else str(10 + i)))
PEOPLE.insert(60, PEOPLE[5])   # Blitz returns one person twice, on different pages


class Blitz(http.server.BaseHTTPRequestHandler):
    calls = {}
    throttled = [2]   # the first two searches get a 429 with Retry-After

    def log_message(self, *a):
        pass

    def reply(self, code, body, headers=None):
        raw = json.dumps(body).encode()
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.endswith('/account/key-info'):
            return self.reply(200, {'max_requests_per_seconds': 400, 'records_remaining': 50000})
        self.reply(404, {})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        path = self.path.split('/v2')[-1]
        Blitz.calls[path] = Blitz.calls.get(path, 0) + 1
        if self.headers.get('x-api-key') != 'fake-blitz-key':
            return self.reply(401, {})
        if path == '/search/people':
            if Blitz.throttled[0] > 0:
                Blitz.throttled[0] -= 1
                return self.reply(429, {'message': 'slow down'}, {'Retry-After': '7'})
            band = body['company']['employee_range'][0]
            tier_top = 'include' in body['people'].get('job_title', {})
            if band == '51-200' and tier_top:
                return self.reply(422, {'message': "Invalid industry 'Women\\'s Handbag Manufacturing'"})
            if band != '11-50' or not tier_top:
                return self.reply(200, {'results': [], 'total_results': 0, 'cursor': None})
            start = int(body.get('cursor') or 0)
            page = PEOPLE[start:start + 25]
            nxt = start + 25 if start + 25 < len(PEOPLE) else None
            results = [{'linkedin_url': li, 'first_name': 'Pat', 'last_name': li.rsplit('-', 1)[1], 'full_name': 'Pat Tester',
                        'location': {'city': 'Austin', 'state_code': 'TX', 'country_code': 'US'},
                        'experiences': [{'job_is_current': True, 'job_title': 'CEO', 'company_name': 'Acme',
                                         'company_domain': 'acme.test',
                                         # person 113's company has an employee count too big for the table
                                         'company_linkedin_url': 'https://www.linkedin.com/company/' + ('huge' if emp.startswith('9999') else 'acme')}]}
                       for li, _, _, emp in page]
            return self.reply(200, {'results': results, 'total_results': len(PEOPLE), 'cursor': str(nxt) if nxt else None,
                                    'fair_usage': {'records_remaining': 40000}})
        person = next((p for p in PEOPLE if p[0] == body.get('person_linkedin_url')), None)
        if path == '/enrichment/email':
            return self.reply(200, {'found': bool(person and person[1]), 'email': f'ceo{person[0].rsplit("-", 1)[1]}@acme.test' if person else None})
        if path == '/enrichment/phone':
            return self.reply(200, {'found': bool(person and person[2]), 'phone': '+1 512 555 0100' if person else None})
        if path == '/enrichment/company':
            huge = body.get('company_linkedin_url', '').endswith('/huge')
            return self.reply(200, {'company': {'name': 'Acme', 'domain': 'acme.test', 'size': '11-50', 'industry': 'Software',
                                                'employees_on_linkedin': 99999999999 if huge else 42, 'founded_year': 19,
                                                'hq': {'country_code': 'US'}}})
        self.reply(404, {})


# ---- fault-injecting proxy in front of the local Supabase ---------------------------------------------------
class Proxy(http.server.BaseHTTPRequestHandler):
    plan = []      # per POST to us_data_list, in order: 'ok' | 'saved-then-503' | 'saved-then-hang' | 'drop'
    posts = [0]

    def log_message(self, *a):
        pass

    def forward(self, method):
        n = int(self.headers.get('content-length') or 0)
        data = self.rfile.read(n) if n else None
        mode = 'ok'
        if method == 'POST' and self.path.startswith('/rest/v1/us_data_list'):
            i = Proxy.posts[0]
            Proxy.posts[0] += 1
            mode = Proxy.plan[i] if i < len(Proxy.plan) else 'ok'
        if mode == 'drop':   # never reaches the database
            self.close_connection = True
            self.connection.close()
            return
        req = urllib.request.Request(LOCAL_API + self.path, data=data, method=method,
                                     headers={k: v for k, v in self.headers.items() if k.lower() not in ('host', 'content-length')})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                code, body, ctype = r.status, r.read(), r.headers.get('content-type', '')
        except urllib.error.HTTPError as e:
            code, body, ctype = e.code, e.read(), e.headers.get('content-type', '')
        if mode == 'saved-then-503':
            code, body = 503, b'{"message":"upstream timeout"}'
        if mode == 'saved-then-hang':
            time.sleep(3)   # past the importer's 2 s timeout
        self.send_response(code)
        self.send_header('content-type', ctype or 'application/json')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.forward('GET')

    def do_POST(self):
        self.forward('POST')


def load_importer(blitz_url, proxy_url, state_file):
    os.environ.update({'BLITZ_API_KEY': 'fake-blitz-key', 'BLITZ_API_URL': blitz_url + '/v2', 'SUPABASE_URL': proxy_url,
                       'SUPABASE_SERVICE_ROLE_KEY': service_key(), 'BLITZ_STATE_FILE': state_file, 'BLITZ_SUPABASE_TIMEOUT': '2'})
    spec = importlib.util.spec_from_file_location('blitz_us_leads', os.path.join(SCRIPTS, 'blitz-us-leads.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class BlitzUsLeads(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sql(f"delete from public.us_data_list where linkedin_url like '{TAG}%'")
        cls.blitz, cls.blitz_url = serve(Blitz)
        cls.proxy, cls.proxy_url = serve(Proxy)
        cls.tmp = tempfile.mkdtemp()
        cls.sleeps = []
        real_sleep = time.sleep

        def fast_sleep(s):   # record back-offs without waiting for them
            cls.sleeps.append(s)
            real_sleep(min(s, 0.01))
        cls.real_sleep, time.sleep = real_sleep, fast_sleep

    @classmethod
    def tearDownClass(cls):
        time.sleep = cls.real_sleep
        sql(f"delete from public.us_data_list where linkedin_url like '{TAG}%'")
        cls.blitz.shutdown()
        cls.proxy.shutdown()

    def run_importer(self, state, *args):
        mod = load_importer(self.blitz_url, self.proxy_url, state)
        argv, sys.argv = sys.argv, ['blitz-us-leads.py', '--pages', '3', *args]
        try:
            mod.main()
        finally:
            sys.argv = argv
        return mod

    def saved(self):
        return sql(f"select count(*), count(distinct linkedin_url) from public.us_data_list where linkedin_url like '{TAG}%'").split('|')

    def test_1_failures_on_every_side_and_no_duplicates(self):
        # people with an email and a mobile, once each; person 113 is rejected by the table (integer overflow)
        expect = len({li for li, e, p, _ in PEOPLE if e and p}) - 1
        Proxy.plan = ['saved-then-503', 'saved-then-hang', 'drop']
        state = os.path.join(self.tmp, 'run1.json')
        t0 = time.time()
        self.run_importer(state)
        took = time.time() - t0
        total, distinct = map(int, self.saved())
        self.assertEqual(distinct, total, 'nobody saved twice, even when a saved batch reported a failure')
        self.assertEqual(total, expect, 'everyone with an email and a mobile saved, the bad row skipped')
        self.assertEqual(sql(f"select count(*) from public.us_data_list where linkedin_url = '{TAG}113'"), '0')
        self.assertIn(7.0, self.sleeps, "Blitz's Retry-After (7 s) was honoured on a 429")
        st = json.load(open(state))
        self.assertEqual(st['stats'].get('slices refused'), 1, 'the 422 slice was skipped, not fatal')
        self.assertEqual(st['stats'].get('rejected by table'), 1)
        self.assertEqual(st['saved'], expect)
        print(f'\n    {expect} leads through 3 injected database failures and 2 rate limits in {took:.1f} s', file=sys.stderr)

    def test_2_rerun_from_scratch_adds_nobody(self):
        before = self.saved()
        Proxy.plan, Proxy.posts[0] = [], 0
        calls_before = dict(Blitz.calls)
        self.run_importer(os.path.join(self.tmp, 'fresh.json'))
        self.assertEqual(self.saved(), before, 'a second full run finds everyone already saved')
        # and spends no lookups on people already in the table: only the 17 never saved are looked up again
        # (no email, no mobile, or rejected by the table)
        unsaved = len({li for li, *_ in PEOPLE}) - int(before[0])
        self.assertEqual(Blitz.calls.get('/enrichment/email', 0) - calls_before.get('/enrichment/email', 0), unsaved)

    def test_3_crash_while_saving_progress_keeps_the_old_file(self):
        mod = load_importer(self.blitz_url, self.proxy_url, os.path.join(self.tmp, 'crash.json'))
        mod.save_state({'tier': 1, 'slices': [], 'cursor': None, 'saved': 5, 'stats': {}})
        real_dump = json.dump

        def dying_dump(obj, f, **kw):
            f.write('{"tier": 3, "sli')   # half a file, then the process dies
            raise KeyboardInterrupt
        json.dump = dying_dump
        try:
            with self.assertRaises(KeyboardInterrupt):
                mod.save_state({'tier': 3, 'slices': [], 'cursor': None, 'saved': 9, 'stats': {}})
        finally:
            json.dump = real_dump
        self.assertEqual(json.load(open(mod.STATE))['saved'], 5, 'the last complete progress file survives')

    def test_4_database_down_for_good_stops_the_run_without_saving_twice(self):
        mod = load_importer(self.blitz_url, 'http://127.0.0.1:9', os.path.join(self.tmp, 'down.json'))   # nothing listens on 9
        with self.assertRaises(mod.Unsure):
            mod.rest('GET', 'us_data_list?select=linkedin_url&limit=1', tries=3)


if __name__ == '__main__':
    unittest.main(verbosity=2)
