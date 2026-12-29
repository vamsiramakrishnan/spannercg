#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for run in results reversed confirmation; do
  export BENCH_RESULTS="$PWD/$run"
  args=()
  if [[ "$run" == results ]]; then args=(--proof); fi
  python3 replay/report.py "${args[@]}" >"$tmp/recomputed.json"
  cmp "$tmp/recomputed.json" "$run/results.json"
  python3 replay/phases.py >"$tmp/phases.json"
  cmp "$tmp/phases.json" "$run/phases.json"
  status=0
  python3 replay/report.py "${args[@]}" --gate >"$tmp/gated.json" || status=$?
  cmp "$tmp/recomputed.json" "$tmp/gated.json"
  test "$(cat "$run/gate.exit")" = "$status"
  echo "$run matched. Strict performance gate exited $status"
done
python3 replay/combine.py results reversed >"$tmp/combined.json"
cmp "$tmp/combined.json" combined.json
python3 replay/warm.py >"$tmp/warm.json"
cmp "$tmp/warm.json" warm.json
python3 - <<'CHECK'
import json
from pathlib import Path
def read(folder, suffix):
    return [json.loads(line) for line in (Path(folder)/('final.jsonl'+suffix)).read_text().splitlines()]
for suffix, metrics in [('', ['sha','remote','normalized']), ('.reads', ['op','count','results'])]:
    keys = ['name','arm','i',*metrics]
    def project(folder):
        return [[r[k] for k in keys] for r in read(folder, suffix)]
    assert project('results') == project('confirmation'), 'PR tip changed an observation'
CHECK
echo "Recomputed all summaries and verified PR tip parity"
