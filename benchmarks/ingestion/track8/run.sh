#!/usr/bin/env bash
# Fresh throwaway emulator per experiment. No production endpoints.
set -euo pipefail
cd "$(dirname "$0")/../track7"
: "${TRACK7_DEVELOP:?build the pinned develop checkout first}"
: "${CORPUS:?absolute path to the histories from segments/replay/fetch.cjs}"
: "${EMULATOR_DIR:?directory containing emulator_main}"
: "${RESULTS:?new absolute output directory}"
[[ $RESULTS = /* && ! -e "$RESULTS" ]]
dest=$RESULTS
mkdir "$dest"
export TRACK7_CONTROL="$TRACK7_DEVELOP" FUNCTION_TRIAL=1 FLEET_SIZE=50000
export SPANNERCG_STORED_DIGEST=0 TRACK8_FRESH=0 SPANNERCG_TELEMETRY=0
unset TRACK8_HELD TRACK8_ORACLE TRACK8_ARMS
cp oracle.json "$dest/"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -r ../segments/replay "$work/replay"
ln -s "$CORPUS" "$work/corpus"
ln -s "$TRACK7_DEVELOP" "$work/frozen"
ln -s "$(realpath ../../..)" "$work/scg"
ln -s "$(realpath ../../../node_modules)" "$work/replay/node_modules"
TRACK7_REPLAY="$work/replay" TRACK8_HELD="$dest/oracle-held.json" node --no-wasm-code-gc oracle.cjs
RESULTS="$dest/bindings" BINDING_AUDIT=1 SPANNERCG_PERSIST_FUNCTIONS=1 SPANNERCG_DIRECT_CALLS=1 bash run.sh
screen() {
  local stored=0
  if [[ $2 = *digest* ]]; then stored=1; fi
  RESULTS="$dest/$1" TRACK8_ARMS="$2" SPANNERCG_STORED_DIGEST="$stored" bash rounds.sh "${@:3}"
}
screen reference rows,v1,functions 0 1 2
screen sizes 64,256,1024 0
screen storage 256,256+columns,256+digest 0
screen cpu 256+encode,256+parse,256+cache 0
screen local functions,direct,direct+persist 0
export TRACK8_FRESH=1 TRACK8_ARMS=rows,v1,direct+256+digest+cache SPANNERCG_STORED_DIGEST=1
export SLOTS=27 GRAPH_ONLY=1 NO_WASM_GC=1 AUDIT_ALL=1 RESULTS="$dest/final"
mkdir "$RESULTS"
NEIGHBOR_MANIFEST="$RESULTS/neighbors.json" bash fleet.sh bash -ec '
  bash run.sh {0..26}
  node verify.cjs after >"$RESULTS/after.json"
' >"$RESULTS/replay.log" 2>&1
export TRACK8_ORACLE="$dest/oracle-held.json"
screen held "$TRACK8_ARMS" 0
python3 ../track8/analyze.py "$dest" >"$dest/summary.json"
