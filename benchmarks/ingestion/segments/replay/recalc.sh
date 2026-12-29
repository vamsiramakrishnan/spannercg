#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
python3 replay/report.py "$@" >objlogs/results.json
python3 replay/phases.py >objlogs/phases.json
status=0
python3 replay/report.py "$@" --gate >objlogs/gated.json || status=$?
cmp objlogs/results.json objlogs/gated.json
echo "$status" >objlogs/gate.exit
echo "Strict performance gate exited $status"
