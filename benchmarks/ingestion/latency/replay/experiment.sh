#!/usr/bin/env bash
# One isolated loopback database per experiment. Stop the emulator on exit.
set -euo pipefail
cd "$(dirname "$0")"
. ./env.sh
d="${EMULATOR_DIR:-$PWD/../emu/bin/cloud_spanner_emulator}"
LD_LIBRARY_PATH="$d" "$d/emulator_main" --host_port="$SPANNER_EMULATOR_HOST" >"../objlogs/$1-emulator.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
sleep 1
kill -0 "$pid"
case "$1" in
  replay) node seed.cjs; node pool.cjs; node run.cjs ;;
  reader) node reader.cjs ;;
  extended) node seed.cjs 1000; export EXTENDED=1; node pool.cjs; SAMPLES=../objlogs/extended.jsonl node run.cjs ;;
  fleet) node seed.cjs 1000; node fleet.cjs >../objlogs/fleet.jsonl ;;
  recovery) node recover.cjs ;;
  tests)
    node seed.cjs 1000
    node preflight.cjs
    cd ../scg
    export SPANNERCG_SPANNER_TEST_PROJECT=local-fleet SPANNERCG_SPANNER_TEST_INSTANCE=test
    unset SPANNERCG_BATCHWRITE_CONCURRENCY SPANNERCG_INCREMENTAL_RESOLUTION SPANNERCG_EXTRACTION_CACHE
    node_modules/.bin/vitest run --minWorkers=1 --maxWorkers=1 --testTimeout=60000 --hookTimeout=90000 __tests__/{wal-deferral,wal-heal,search-rows,drupal,symbol-identity,position-map,ingest-fleet,git-source,git-invalidation,invalidation,extraction-facts,typescript-calls,push-manifest,spanner-store,spanner-attach,shared-graph,batch-budget,batchwrite-idempotency,delete-files-concurrent,patch-bundles,publication,sync-rebinding,restore-incoming-scoped,architecture-guards,scip-*,push-plan,spanner-client,spanner-clamp,spanner-preflight,registry-consumers}.test.ts
    ;;
  *) exit 2 ;;
esac
