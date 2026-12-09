#!/usr/bin/env bash
# Starts a private local Supabase for the production-readiness suite: every migration in supabase/migrations,
# on ports 58321 (API) and 58322 (database) so it never clashes with other local projects, then seeds the
# fictional volume fixture. Nothing here touches the hosted project.
#
#   bash apps/web/tests/local/start.sh            # 300,000 leads (default)
#   ROWS=50000 bash apps/web/tests/local/start.sh  # smaller, faster
#   bash apps/web/tests/local/start.sh stop        # stop and remove it
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../../.." && pwd)"
WORK="${LOCAL_SUPABASE_WORKDIR:-${TMPDIR:-/tmp}/decibel-test-supabase}"
DB="postgresql://postgres:postgres@127.0.0.1:58322/postgres"

if [ "${1:-}" = "stop" ]; then
  supabase stop --workdir "$WORK" --no-backup
  exit 0
fi

rm -rf "$WORK/supabase"
mkdir -p "$WORK"
cp -R "$REPO/supabase" "$WORK/"
rm -rf "$WORK/supabase/functions/.env" "$WORK/supabase/.temp"
cp "$HERE/bootstrap-external-tables.sql" "$WORK/supabase/migrations/0000_bootstrap_external_tables.sql"
python3 - "$WORK/supabase/config.toml" <<'PY'
import sys
p = sys.argv[1]
s = open(p).read()
s = s.replace('project_id = "decibels"', 'project_id = "decibels-test"')
s = s.replace('[api]\n', '[api]\nport = 58321\n', 1)
s += '\n[db]\nport = 58322\nshadow_port = 58320\nmajor_version = 15\n'
s += '[studio]\nenabled = false\n[inbucket]\nenabled = false\n[analytics]\nenabled = false\n[realtime]\nenabled = false\n[edge_runtime]\nenabled = false\n'
open(p, 'w').write(s)
PY

supabase start --workdir "$WORK" -x studio,imgproxy,logflare,vector,supavisor,realtime,edge-runtime,mailpit >/dev/null
psql "$DB" -q -v rows="${ROWS:-300000}" -f "$HERE/seed-volume.sql"
# build the Postgres search tables (the fallback engine) the same way production's batched sync does
psql "$DB" -Atqc "select public.start_search_sync()" >/dev/null
for _ in $(seq 1 2000); do
  [ "$(psql "$DB" -Atqc 'select public.sync_search_batch()')" = "idle" ] && break
done
echo "Local Supabase ready. export LOCAL_SUPABASE_WORKDIR=$WORK"
