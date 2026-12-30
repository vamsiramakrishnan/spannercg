#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
source ./env.sh
export SPANNER_EMULATOR_HOST=127.0.0.1:9057
root=$(realpath ../../..)
d=$(realpath "${EMULATOR_DIR:?extracted emulator directory}")
tmp=$(mktemp -d)
trap 'if [[ -n "${pid:-}" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi; rm -rf "$tmp"' EXIT
LD_LIBRARY_PATH="$d" "$d/emulator_main" --host_port="$SPANNER_EMULATOR_HOST" >"$tmp/emulator.log" 2>&1 &
pid=$!
sleep 1
kill -0 "$pid"
mkdir -p "$tmp/replay"
cp ../segments/replay/{seed,db}.cjs "$tmp/replay"
ln -s "$root/node_modules" "$tmp/replay/node_modules"
ln -s "$root" "$tmp/frozen"
(cd "$tmp/replay"; node seed.cjs 1000)
cd "$root"
export SPANNERCG_SPANNER_TEST_PROJECT=local-fleet SPANNERCG_SPANNER_TEST_INSTANCE=test
unset SPANNERCG_BATCHWRITE_CONCURRENCY SPANNERCG_INCREMENTAL_RESOLUTION SPANNERCG_EXTRACTION_CACHE
node_modules/.bin/vitest run --minWorkers=1 --maxWorkers=2 --testTimeout=60000 --hookTimeout=90000 \
  __tests__/{edge-columns,function-targets,parallel-sync,function-restart,function-reuse,function-cuts,binding-reuse,demand-graph,segment-codec,segment-publication,git-source,git-invalidation,invalidation,typescript-calls,extraction-facts,position-map,symbol-identity,push-manifest,publication,sync-rebinding,architecture-guards}.test.ts
