#!/usr/bin/env bash
# Runs the whole production-readiness suite against the local stack only:
#   Edge Functions (Deno), the importer and loader (Python), the database suite and the end-to-end flow (Node).
# Start the stack first:  bash apps/web/tests/local/start.sh   (prints LOCAL_SUPABASE_WORKDIR)
#
#   LOCAL_SUPABASE_WORKDIR=... bash apps/web/tests/run-all.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
export LOCAL_SUPABASE_WORKDIR="${LOCAL_SUPABASE_WORKDIR:-${TMPDIR:-/tmp}/decibel-test-supabase}"
export NODE_OPTIONS="${NODE_OPTIONS:-} --no-warnings"
if ! psql "postgresql://postgres:postgres@127.0.0.1:58322/postgres" -Atqc 'select 1' >/dev/null 2>&1; then
  echo "The local test database is not running. Start it with: bash apps/web/tests/local/start.sh"
  exit 2
fi

failed=()
run() {
  local name="$1"
  shift
  echo
  echo "=== $name"
  if ! "$@"; then failed+=("$name"); fi
}

run "Edge Functions: lead-search and import-csv" bash -c "cd '$REPO/supabase/functions' && deno test -A _tests/"
run "Blitz US leads importer" python3 -W ignore -m unittest discover -s "$REPO/scripts/tests"
run "Typesense loader" python3 -W ignore -m unittest discover -s "$REPO/search/typesense/tests"
run "Database suite" node "$HERE/db-suite.mjs"
run "End-to-end main flow" node "$HERE/e2e-main-flow.mjs"

echo
if [ ${#failed[@]} -eq 0 ]; then
  echo "All suites passed."
else
  echo "Failed: ${failed[*]}"
  exit 1
fi
