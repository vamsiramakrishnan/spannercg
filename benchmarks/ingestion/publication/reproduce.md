# Reproduce the publication benchmark

[Writer change](https://github.com/vamsiramakrishnan/spannercg/compare/92860659a8a0dca6a48ca442ab63c9c785cbd150...8771a8625547b572ea481b484a3ab90c4f22ff1c) · [Protocol and failure handling](https://github.com/vamsiramakrishnan/spannercg/blob/8771a8625547b572ea481b484a3ab90c4f22ff1c/docs/ingestion.md#publishing-a-bounded-git-update) · [Results](README.md)

Use a disposable Linux x86-64 directory with Git, Python 3 and Node 24. The original host used Node 24.24. Both writers share locked dependencies, use the same compiler inputs and publish source. Run with no cloud credentials. The test transport is a loopback Spanner emulator.

## Run from source

Start at the root of this evidence branch in the public fork. The overlay order matters. The original harness supplies the input manifest and independent decoder, the latency experiment supplies the paired reader and fault tests, and this directory adds transaction accounting.

```bash
set -euo pipefail
git fetch origin refs/heads/perf/bounded-publication
work=$(mktemp -d)
git worktree add --detach "$work/scg" 8771a8625547b572ea481b484a3ab90c4f22ff1c
git worktree add --detach "$work/frozen" 92860659a8a0dca6a48ca442ab63c9c785cbd150
mkdir "$work"/{corpus,emu,objlogs,replay}
cp benchmarks/ingestion/*.{cjs,py,sh} benchmarks/ingestion/{sources,revisions}.json "$work/replay/"
cp benchmarks/ingestion/latency/replay/* "$work/replay/"
cp benchmarks/ingestion/publication/replay/* "$work/replay/"
cd "$work"
(cd scg && npm ci && npm run build)
ln -s ../scg/node_modules frozen/node_modules
ln -s ../scg/node_modules replay/node_modules
(cd frozen && npm run build)
node replay/fetch.cjs
node replay/fetch.cjs --check
curl -fSL https://dl.google.com/dl/cloudsdk/channels/rapid/components/google-cloud-sdk-cloud-spanner-emulator-linux-x86_64-20261223164614.tar.gz -o emu.tar.gz
echo "55084bdafec6d762a1d4e93b0d91f8dcc4fa37e3ef1e6bd1d8a95e8f646dda0d  emu.tar.gz" | sha256sum -c -
tar -xzf emu.tar.gz -C emu

REVERSE=1 bash replay/experiment.sh replay >objlogs/final.log 2>&1
python3 replay/report.py --serial
for i in 1 2 3 4; do
  stem=reader
  if (( i > 1 )); then stem=reader-$i; fi
  SWAP=$((1-i%2)) bash replay/experiment.sh reader >"objlogs/$stem.json"
done
python3 replay/read-summary.py
bash replay/experiment.sh fleet
SPANNERCG_STABLE_IDS=1 SPANNERCG_POSITION_MAPS=1 bash replay/experiment.sh recovery >objlogs/recovery.log 2>&1
bash replay/experiment.sh extended >objlogs/extended.log 2>&1
bash replay/experiment.sh tests >objlogs/suite.log 2>&1
(
  cd replay
  . ./env.sh
  export SPANNERCG_STABLE_IDS=1 SPANNERCG_POSITION_MAPS=1
  node typescript-proof.cjs ../objlogs/{final,extended}.jsonl >../objlogs/typescript-proof.json
  node audit.cjs >../objlogs/audit.json
)
python3 replay/report.py >objlogs/results.json
python3 replay/phases.py >objlogs/phases.json
```

The final serial replay reversed the initial diagnostic order and repository slots, alternating within each pair. The run seeded a fresh emulator on port 9016 and waited for the other tests to finish before timing. Running the script above sequentially on 9010 gives the same workload. Setup, clean checkout validation, per-revision oracle builds and query probes are outside the ingestion timer. The timer includes Git inputs, extraction, resolution, SQLite and publication through the registry commit. The 29 updates begin after all 50,000 scopes have graph rows.

## Accounting

- Count SDK transaction helper calls separately from callback attempts. Wrap transaction writes with the existing UTF-8 estimator. Include only a committed attempt in the mutation totals. Count BatchWrite requests separately from mutation groups.
- Planned data bytes include graph mutations inside transactions. Estimated publication bytes also include graph metadata and registry transaction mutations. These estimates exclude RPC framing, retries, indexes, service-side amplification and reads. A reduction in BatchWrite traffic by itself cannot establish a reduction in total bytes.
- For each revision compare all six payload digests against a clean rebuild and the local graph. Check head SHA, writer fence, job ID and state, and all 49,988 neighboring sentinels. Repeat compiler checks on the wider TypeScript slice. The ledger and writer tests inject faults in both transaction boundaries.
- History reads use 48 pairs per operation. Their nearest-rank p99 is the maximum. The independent reader fixture uses four emulator launches, 80 fresh incoming pairs and 800 warm pairs per operation. Both writers already use one SQL call for fresh inbound edges. These measurements do not establish hosted Spanner latency or statistical equivalence.

## Recalculate from saved observations

From this directory, run the following in a fresh shell. Each strict gate exits 1 on any measured regression. The serial gate also requires 100× across overall, cold, incremental and changed totals.

```bash
set -eu
scratch=$(mktemp -d)
mkdir "$scratch"/{replay,objlogs}
cp replay/{report,phases}.py ../latency/replay/read-summary.py ../revisions.json "$scratch/replay/"
cp results/* "$scratch/objlogs/"
cd "$scratch"
gzip -dk objlogs/audit.json.gz
python3 replay/report.py >computed.json
cmp objlogs/results.json computed.json
python3 replay/phases.py >computed-phases.json
cmp objlogs/phases.json computed-phases.json
python3 replay/read-summary.py >reader.txt
cmp objlogs/reader-stats.log reader.txt
python3 replay/report.py --gate >/dev/null || echo "End-to-end gate exited $?"
python3 replay/read-summary.py --gate >/dev/null || echo "Reader gate exited $?"
```
