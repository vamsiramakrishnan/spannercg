#!/usr/bin/env bash
# Set CANDIDATE_DIR to the built checkout. Requires the global Spanner emulator or EMULATOR_DIR.
set -euo pipefail
cd "$(dirname "$0")"
export CANDIDATE_DIR="$(realpath "${CANDIDATE_DIR:-../scg}")"
export NODE_PATH="$CANDIDATE_DIR/node_modules"
d="$(realpath "${EMULATOR_DIR:-../emu/bin/cloud_spanner_emulator}")"
export NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1 SPANNER_EMULATOR_HOST=127.0.0.1:9015
export SPANNERCG_STABLE_IDS=1 SPANNERCG_TELEMETRY=0 SPANNERCG_BATCHWRITE_CONCURRENCY=1
unset SPANNERCG_SPANNER_TEST_INSTANCE SPANNERCG_SPANNER_TEST_PROJECT
LD_LIBRARY_PATH="$d" "$d/emulator_main" --log_requests --host_port="$SPANNER_EMULATOR_HOST" > >(
  # Extract handler timestamps only. Never retain SQL, request or response payloads.
  awk '/^I[0-9]+ .*handler.h:[0-9]+\] (Request\[Spanner.ExecuteStreamingSql\]|Sending streaming response:|Response\[Spanner.ExecuteStreamingSql\])/ {
    sub(/^00:00:/,"",$2); print $2,$3,substr($5,1,3)
  }' >server.txt
) 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
sleep 1
kill -0 "$pid"
node profile.cjs
kill "$pid"; wait "$pid" || true
trap - EXIT
wait
python3 summarize.py
