#!/usr/bin/env bash
# Local development schema and 49,973 neighboring single-file graphs. Reserve org/r49973..49999 for trial arms.
set -euo pipefail
cd "$(dirname "$0")"
source ./env.sh
export FLEET_SIZE=${FLEET_SIZE:-50000}
[[ $FLEET_SIZE == 50000 || $FLEET_SIZE == 1000 ]]
[[ $SPANNER_EMULATOR_HOST =~ ^127\.0\.0\.1:90[0-9][0-9]$ ]]
export NEIGHBOR_MANIFEST=${NEIGHBOR_MANIFEST:-"$PWD/neighbors.json"}
export SLOTS=${SLOTS:-27}
[[ $SLOTS == 27 || $SLOTS == 9 ]]
neighbors=$((FLEET_SIZE-SLOTS))
if [[ -d ../scg/dist ]]; then fallback=../scg; else fallback=../../..; fi
root=$(realpath "${DEVELOP_DIR:-$fallback}")
emu=$(realpath "${EMULATOR_DIR:-../bench/emu/bin/cloud_spanner_emulator}")
test -f "$root/dist/db/spanner-store.js"
test -f "$root/node_modules/@google-cloud/spanner/package.json"
test -x "$emu/emulator_main"
work=$(mktemp -d)
trap 'if [[ -n "${pid:-}" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi; rm -rf "$work"' EXIT
mkdir "$work/replay"
scripts="$root/benchmarks/ingestion/segments/replay"
cp "$scripts"/{db,seed}.cjs "$work/replay/"
sed "s/?0:49988/?0:$neighbors/" "$scripts/pool.cjs" >"$work/replay/pool.cjs"
grep -q "?0:$neighbors" "$work/replay/pool.cjs"
ln -s "$root" "$work/frozen"
ln -s "$root/node_modules" "$work/replay/node_modules"
LD_LIBRARY_PATH="$emu" "$emu/emulator_main" --host_port="$SPANNER_EMULATOR_HOST" >"$work/emulator.log" 2>&1 &
pid=$!
sleep 1
if ! kill -0 "$pid"; then cat "$work/emulator.log"; exit 1; fi
(
 cd "$work/replay"
 node seed.cjs "$FLEET_SIZE"
 node pool.cjs
 node - <<'NODE'
const {client,instance,reg}=require('./db.cjs')
const catalog=instance.database(reg.database)
catalog.table('repos').update(Array.from({length:+process.env.SLOTS},(_,i)=>({repo_id:'org/r'+String(Number(process.env.FLEET_SIZE)-Number(process.env.SLOTS)+i).padStart(5,'0'),head_sha:null})))
 .then(()=>catalog.close()).then(()=>client.close()).catch(e=>{console.error(e); process.exit(1)})
NODE
)
export DEVELOP_DIR="$root"
node verify.cjs before
echo "Ready at $SPANNER_EMULATOR_HOST"
if (( $# )); then "$@"; else wait "$pid"; fi
