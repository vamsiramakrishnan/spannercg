#!/usr/bin/env bash
# Recheck graph/receipt digests, query equality and independently aggregated timings.
set -euo pipefail
unset PYTHONOPTIMIZE
cd "$(dirname "$0")"
scripts="${SEGMENT_REPLAY_DIR:-../segments/replay}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp "$scripts"/{report.py,phases.py,revisions.json,run.cjs,env.sh} "$tmp/"
for variant in segments rows; do
  args=()
  if [[ $variant == rows ]]; then
    patch -s -d "$tmp" -p1 < rows.patch
  else
    args+=(--proof)
  fi
  export BENCH_RESULTS="$PWD/$variant"
  python3 "$tmp/report.py" "${args[@]}" >"$tmp/results.json"
  cmp "$tmp/results.json" "$variant/results.json"
  python3 "$tmp/phases.py" >"$tmp/phases.json"
  cmp "$tmp/phases.json" "$variant/phases.json"
  status=0
  python3 "$tmp/report.py" "${args[@]}" --gate >"$tmp/gated.json" || status=$?
  cmp "$tmp/results.json" "$tmp/gated.json"
  test "$(cat "$variant/gate.exit")" = "$status"
  echo "$variant matched. Strict performance gate exited $status"
done
python3 - <<'PY'
import json
from pathlib import Path
def audit(folder,suffix):
    rows=[json.loads(s) for s in (Path(folder)/('final.jsonl'+suffix)).read_text().splitlines()]
    if suffix:
        return [(r['arm'],r['name'],r['i'],r['op'],r['count'],r['results']) for r in rows]
    return [(r['arm'],r['name'],r['i'],r['sha'],r['remote'],r['normalized'],
             r['firstRead']['count'],r['firstRead']['results']) for r in rows]
for suffix,expected in [('',70),('.reads',972)]:
    data=audit('segments',suffix)
    assert len(data)==expected and data==audit('rows',suffix),'cross-run mismatch'
print('Cross-run graph, receipt and ordered probe parity verified')
PY
