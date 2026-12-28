#!/usr/bin/env bash
set -eu
# Run inside a clean copy of this directory. All three arguments are directories.
archives=${1:?archive directory required}
base=${2:?built PR 99 checkout}
candidate=${3:?built patched checkout}
python3 prepare.py "$archives"
python3 oracle.py "$base"
python3 probes.py "$base"
python3 run.py "$base" base1
python3 run.py "$candidate" grouped1 --batch --group
python3 run.py "$candidate" grouped2 --batch --group --reverse
python3 run.py "$base" base2 --reverse
node process.cjs "$base" api-base original
node process.cjs "$candidate" api-batch batch
node process.cjs "$candidate" api-batch2 batch reverse
node process.cjs "$base" api-base2 original reverse
python3 score.py base1 grouped1 grouped2 base2 > results.json
cat results.json
