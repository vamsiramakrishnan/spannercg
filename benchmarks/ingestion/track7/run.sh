#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
source ./env.sh
: "${TRACK7_DEVELOP:?unmodified develop build}" "${RESULTS:?empty output directory}"
export SPANNERCG_STABLE_IDS=1 SPANNERCG_POSITION_MAPS=1
export TRACK7_SRC=$(realpath ../../..)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export TRACK7_REPLAY="$tmp/replay"
cp -r ../segments/replay "$TRACK7_REPLAY"
ln -s "$TRACK7_SRC" "$tmp/scg"
ln -s "$TRACK7_DEVELOP" "$tmp/frozen"
ln -s "$TRACK7_SRC/node_modules" "$TRACK7_REPLAY/node_modules"
if [[ -n ${CORPUS:-} ]]; then ln -s "$CORPUS" "$tmp/corpus"; else node "$TRACK7_REPLAY/fetch.cjs"; fi
mkdir -p "$RESULTS"
if [[ ${BINDING_AUDIT:-0} == 1 ]]; then
  SPANNERCG_TS_REUSE=1 node --no-wasm-code-gc bindings.cjs
  exit
fi
if [[ ${SEMANTIC_ONLY:-0} == 1 ]]; then node semantic.cjs; exit; fi
if [[ ${REGEN:-0} == 1 ]]; then
  cp oracle.cjs "$tmp/"
  node "$tmp/oracle.cjs"
  cmp oracle.json "$tmp/oracle.json"
fi
if (( !$# )); then set -- {0..26}; fi
flags=(--max-old-space-size=5270)
if [[ ${NO_WASM_GC:-0} == 1 ]]; then flags+=(--no-wasm-code-gc); fi
node "${flags[@]}" trial.cjs "$@"
