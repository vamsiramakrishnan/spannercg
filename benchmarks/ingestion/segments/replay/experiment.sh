#!/usr/bin/env bash
# All RPCs stay on the selected loopback port.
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
  extended) node seed.cjs 1000; export EXTENDED=1; node pool.cjs; SAMPLES=../objlogs/extended.jsonl node run.cjs ;;
  smoke) node seed.cjs 1000; EXTENDED=1 node pool.cjs; SMOKE=kubernetes SAMPLES=../objlogs/smoke.jsonl node run.cjs ;;
  *) exit 2 ;;
esac
