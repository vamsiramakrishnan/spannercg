# Reproduce the latency experiments

Use a disposable Linux x86-64 directory. The locked dependencies and local emulator used Node 24.24, Python 3.12 and Git 2.56. Use a clean shell without cloud credentials or SpannerCG configuration. The scripts target loopback ports 9010 and 9015 only. They read Git blobs without running code from the corpus.

Start in a clone of the fork checked out at this evidence revision. The files under [replay](replay) replace the corresponding files in the [earlier harness](../). The only production difference between the two arms is the change under review. Both enable stable IDs, file maps, incremental resolution and extraction facts.

```bash
set -euo pipefail
git fetch --no-tags origin refs/heads/perf/coordinate-deltas
work=$(mktemp -d)
git worktree add --detach "$work/scg" 92860659a8a0dca6a48ca442ab63c9c785cbd150
git worktree add --detach "$work/frozen" 96ddbbe692d81a71a43927cbee80bc6cb89f1f83
mkdir "$work"/{corpus,emu,objlogs,replay,trace}
cp benchmarks/ingestion/*.{cjs,py,sh} benchmarks/ingestion/{sources,revisions}.json "$work/replay/"
cp benchmarks/ingestion/latency/replay/* "$work/replay/"
cp benchmarks/ingestion/latency/trace/{run.sh,profile.cjs,summarize.py} "$work/trace/"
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

bash replay/experiment.sh replay >objlogs/final.log 2>&1
for i in 1 2 3 4; do
  stem=reader
  if (( i > 1 )); then stem=reader-$i; fi
  SWAP=$((1-i%2)) bash replay/experiment.sh reader >"objlogs/$stem.json"
done
python3 replay/read-summary.py
bash trace/run.sh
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
```

Run each strict gate independently. The exit code is 1 if any measured quantity regresses. The end-to-end gate also requires 100× across overall, cold, incremental and changed-work totals.

```bash
python3 replay/report.py --gate
python3 replay/read-summary.py --gate
```

## Measurement boundaries

- Seed 49,988 neighboring one-file graphs, then load both arms of six windows. All 50,000 scopes are populated before updates. Exclude setup, seed time, correctness checks and query probes from ingestion. Include Git input setup, declaration loading, extraction, resolution, SQLite, graph, source and registry publication through job completion. Alternate arm order within the same process and emulator. The process and Git object cache are shared. Per-arm peak memory cannot be inferred from process RSS.
- Rebuild a physical checkout at each revision. Compare sorted complete payload digests including coordinates, duplicate references and source contents. Verify job IDs, epoch, head, source policy and neighbor sentinels. The independent decoder uses the stored raw maps and tagged sites. The separate wider TypeScript check compares published payloads against a physical TypeScript program. Its times are excluded.
- Count new worker isolates carrying a database path during local indexing, requests to the TypeScript adapter, SDK transaction helpers and BatchWrite calls. SDK helper counts exclude internal retries. Planned bytes cover BatchWrite groups only. Inline registry writes move bytes into a transaction, so these counters cannot establish a total network-byte reduction.
- History queries compare 48 ordered payloads per operation per arm. The separate reader experiment checks a 64-edge fixture after a 28-line and two-column move. Four independent emulator launches alternate which build runs first. Each has 20 fresh store pairs plus four warm-ups and 200 timed warm pairs per operation. Initial setup reads are separate. The reader checks exact target, coordinate, multiplicity and order. Warm search uses the in-process search shim. Use nearest-rank quantiles. Timings are observations without an equivalence margin.
- Profile the mapped candidate separately with one warm handle. Alternate 60 pairs of missing-source and 64-edge queries after four warm-up pairs. Match serial gRPC calls to emulator handler start, first send and completion by sequence, checking thread and containment. Only timestamps and event labels survive the emulator log filter. The handler interval includes emulator queueing within the handler, execution, logging and scheduling. Client thread CPU, event-loop active time and maximum tick spacing overlap with those intervals. Timer resolution is 1 ms. These diagnostic timings include tracing overhead and cannot isolate database CPU or explain a different run's individual outliers.

## Repeat real-history read outliers

The history probe chooses the first non-file, non-import node in the replay's deterministic order. Repeat the Zod outgoing and Guava incoming lookups against independent clean builds of the same Git tips, using a single publication per tip and two warm clients per graph. Use a separate copy of the trace directory so that raw results are preserved.

```bash
cp -r trace histories
export SPANNERCG_NO_STORE_WORKER=1 SPANNERCG_RESOLVE_WORKERS=0 SPANNERCG_SPLIT_EVERY=0
export SPANNERCG_EXTRACTION_CACHE=1 SPANNERCG_INCREMENTAL_RESOLUTION=1
HISTORY=1 bash histories/run.sh
```

The repeat alternates 100 rounds per selector and build. It requires each timed read to issue the same SQL text as the warmed control and to match the ordered payload digest from the full replay. The pool has two loaded repositories. Changes to plan caching, load, historical fragmentation and host scheduling can affect results. Treat this as a diagnostic repeat, separate from the primary latency gate.

## Recalculate from the stored samples

Only Python 3 is required. The results directory includes the row digests, per-query timings, recovery checks and compressed call-by-call compiler audit. Start from the latency directory in this checkout. The trace summarizer overwrites each summary file, so use scratch copies.

```bash
work=$(mktemp -d)
cp -r results "$work/objlogs"
cp -r replay trace histories "$work/"
cp ../revisions.json "$work/replay/"
cp trace/summarize.py "$work/histories/"
cd "$work"
gzip -dc objlogs/audit.json.gz >objlogs/audit.json
python3 replay/report.py >recalculated.json
cmp objlogs/results.json recalculated.json
python3 replay/read-summary.py
python3 trace/summarize.py
python3 histories/summarize.py
```
