# Replay Git ingestion on the loopback Spanner emulator

Compare two independent writers using the same pinned Git objects, selected paths, compiler inputs and source storage. Keep the history serial in each arm. Measure from index setup or sync through graph, registry and job commit. Alternate which arm goes first. Validate the published rows, complete physical rebuild, declaration targets and neighbor isolation outside the timer. Use a clean shell without cloud credentials. The scripts never execute code from the sample histories.

See the [coordinate results](coordinates.md) and the [earlier ingestion measurements](results.md).

## Coordinate comparison

Run from this evidence branch on Linux x86-64 with Node 24.24, Python 3.12, Git 2.56 and port 9010 free. The scripts require the public fork and sample Git histories, npm dependencies and a checksummed emulator. The control uses the previous stable declaration IDs. The candidate adds occurrence keys and sparse location updates. Both builds enable `SPANNERCG_STABLE_IDS=1` in the paired replay.

```bash
set -euo pipefail
git fetch --no-tags https://github.com/vamsiramakrishnan/spannercg.git refs/heads/perf/coordinate-deltas refs/heads/perf/ingest-evidence
work=$(mktemp -d)
git worktree add --detach "$work/scg" 658df00316809d2a2057879ba9905cb99573fc7f
git worktree add --detach "$work/frozen" e202c2f7f201789b8fa19d0f95bb3204a3bcb644
cp -r benchmarks/ingestion "$work/replay"
cd "$work"
mkdir corpus emu objlogs
(cd scg && npm ci && npm run build)
ln -s ../scg/node_modules frozen/node_modules
ln -s ../scg/node_modules replay/node_modules
(cd frozen && npm run build)
node replay/fetch.cjs
node replay/fetch.cjs --check
curl -fSL https://dl.google.com/dl/cloudsdk/channels/rapid/components/google-cloud-sdk-cloud-spanner-emulator-linux-x86_64-20261223164614.tar.gz -o emu.tar.gz
echo "55084bdafec6d762a1d4e93b0d91f8dcc4fa37e3ef1e6bd1d8a95e8f646dda0d  emu.tar.gz" | sha256sum -c -
tar -xzf emu.tar.gz -C emu
bash replay/experiment.sh replay 2>&1 | tee objlogs/final.log
python3 replay/report.py --serial >objlogs/summary.json
bash replay/experiment.sh reader >objlogs/reader.json
for i in 2 3 4; do
  SWAP=$((1 - i % 2)) bash replay/experiment.sh reader >"objlogs/reader-$i.json"
done
python3 replay/read-summary.py
bash replay/experiment.sh tests >objlogs/tests.log 2>&1
SPANNERCG_STABLE_IDS=1 bash replay/experiment.sh recovery >objlogs/recovery.log 2>&1
python3 replay/report.py --serial --gate
```

Each arm must match its own clean rebuild including the versioned registry fingerprint. The comparison requires identical node IDs, exact positions, ordered payloads, reference multiplicities and normalized digests. Eight rounds alternate which arm runs its reads first. Exact and ranked results include returned coordinates, score and order. Adjacency order is checked directly. Synthetic timestamps are omitted.

In `mutations`, compare `updates` and `typescriptInsertion` separately. The latter isolates TypeScript `fa38120`. `rows` counts full upserts, sparse relocations and logical deletes including cascades. `plannedByTable` counts explicit SDK rows by table and operation before retries. Sparse updates still write rows. The serial gate checks only the paired replay and reader samples. The original 100× and strict regression thresholds remain in force.

The serial gate exits nonzero if any correctness check fails, any measured metric regresses or speedup falls below 100× for any of cold, changed, updates and overall. The paired sample contains one trial at each revision for each arm. A slower observation fails that gate even when the timing difference might be noise.

### Warm read probe

Two pooled repositories receive the same 32-way synthetic graph. After publishing and warming search, both writers patch the fixture by moving declarations and sites 28 lines and two columns. The probe verifies pending-reference pagination, including an exact duplicate. It checks every result against the fixture and matches ordered payload digests across arms, excluding synthetic reference IDs and sequence values. Each operation has four warm-up rounds then 200 paired rounds with alternating arm order. Each of four runs starts a fresh emulator. Runs two and four swap the first arm, database initialization order and repository IDs. Times in milliseconds include API execution and decoding. Digest checks and setup are excluded. `sqlCalls` counts remote query helper invocations in measured rounds. Warm exact and ranked searches use the local search shim. Keep these observations separate from the Git history replay.

## Scope and costs

- Six path windows come from five public repositories. There are 35 paired revisions, 4–19 indexed files per snapshot and 49,988 single-file neighbor scopes. This measures one serial writer on a populated emulator. No 50,000-history throughput claim follows.
- Client CPU excludes the emulator and Git subprocesses. SQLite pages include the bounded image cache. RSS comes from a process shared by both arms and cannot establish per-arm memory parity. Planned mutation bytes exclude retries and protocol overhead. SQL counts cover the two stores' query helpers, excluding transactions. BatchWrite requests and groups are measured at the SDK.
- Each operation in the history replay has 48 samples. The reported p99 is the maximum. The synthetic probe is separate and does not cover multi-hop production queries.
- For the earlier baseline, see the [original instructions and data](https://github.com/vamsiramakrishnan/spannercg/tree/e202c2f7f201789b8fa19d0f95bb3204a3bcb644/benchmarks/ingestion).
