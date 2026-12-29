#!/usr/bin/env bash
# Run from a fresh developer checkout of the develop branch.
set -euo pipefail
unset PYTHONOPTIMIZE
cd "$(dirname "$0")"
root=$(git rev-parse --show-toplevel)
evidence=$PWD
work=$(mktemp -d)
echo "Outputs under $work"
git -C "$root" worktree add --detach "$work/scg" 5af31851592f0dabc0a2e6890c31491ec1f4e12e
git -C "$root" worktree add --detach "$work/frozen" 8771a8625547b572ea481b484a3ab90c4f22ff1c
mkdir "$work"/{corpus,emu,objlogs}
cp -r ../segments/replay "$work/"
cd "$work"
(cd scg && npm ci && npm run build)
ln -s ../scg/node_modules frozen/node_modules
ln -s ../scg/node_modules replay/node_modules
(cd frozen && npm run build)
sha256sum -c "$evidence/build.sha256"
node replay/fetch.cjs
node replay/fetch.cjs --check
curl -fsSL https://dl.google.com/dl/cloudsdk/channels/rapid/components/google-cloud-sdk-cloud-spanner-emulator-linux-x86_64-20261223164614.tar.gz -o emu.tar.gz
echo '55084bdafec6d762a1d4e93b0d91f8dcc4fa37e3ef1e6bd1d8a95e8f646dda0d  emu.tar.gz' | sha256sum -c -
tar -xzf emu.tar.gz -C emu
unset SMOKE SAMPLES EXTENDED REVERSE BENCH_RESULTS
bash replay/experiment.sh replay >objlogs/final.log 2>&1
bash replay/recalc.sh
mv objlogs segments
cp -r replay segment-scripts
mkdir objlogs
patch -s -d replay -p1 < "$evidence/rows.patch"
bash replay/experiment.sh replay >objlogs/final.log 2>&1
bash replay/recalc.sh
mv objlogs rows
mv segments objlogs
mv replay row-scripts
mv segment-scripts replay
bash replay/experiment.sh extended >objlogs/extended.log 2>&1
bash replay/compile-proof.sh
bash replay/recalc.sh --proof
mv objlogs segments
cp "$evidence"/{verify.sh,rows.patch} .
SEGMENT_REPLAY_DIR=./replay bash verify.sh
