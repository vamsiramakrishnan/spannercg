#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
emu_dir="${EMULATOR_DIR:-$PWD/bin/cloud_spanner_emulator}"
export SPANNER_EMULATOR_HOST=127.0.0.1:9063 SPANNERCG_TELEMETRY=0
unset SPANNERCG_SPANNER_TEST_PROJECT SPANNERCG_SPANNER_TEST_INSTANCE
python3 -c "import socket; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); s.bind(('127.0.0.1',9063))"
LD_LIBRARY_PATH="$emu_dir" "$emu_dir/emulator_main" --host_port="$SPANNER_EMULATOR_HOST" >"local-$$.log" 2>&1 &
emu=$!
trap 'kill "$emu" 2>/dev/null || true' EXIT
sleep 1
kill -0 "$emu"
python3 -c "import socket; socket.create_connection(('127.0.0.1',9063),2)"
"$@"
