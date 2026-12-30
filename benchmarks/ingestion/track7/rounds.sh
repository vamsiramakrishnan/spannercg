#!/usr/bin/env bash
# Isolate the three rounds so the writer process holds only 9 warm parents.
set -euo pipefail
cd "$(dirname "$0")"
: "${TRACK7_CONTROL:?previous Track 7 build}" "${RESULTS:?output directory}"
export SLOTS=9 GRAPH_ONLY=1 NO_WASM_GC=1 AUDIT_ALL=1
if (( !$# )); then set -- 0 1 2; fi
for rep in "$@"; do
  [[ $rep =~ ^[012]$ ]]
  dir="$RESULTS/round-$rep"
  mkdir -p "$dir"
  export NEIGHBOR_MANIFEST="$dir/neighbors.json"
  START=$((9*rep)) RESULTS="$dir" bash fleet.sh bash -ec '
    bash run.sh $(seq "$START" "$((START+8))")
    node verify.cjs after > "$RESULTS/after.json"
  ' > "$dir/replay.log" 2>&1
done
