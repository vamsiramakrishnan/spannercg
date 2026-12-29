# Replay Git ingestion on the loopback Spanner emulator

Compare two independent writers using the same pinned Git objects, selected paths, compiler inputs and source storage. Keep the history serial in each arm. Measure from index setup or sync through graph, registry and job commit. Alternate which arm goes first. Validate the published rows, complete physical rebuild, declaration targets and neighbor isolation outside the timer. Use a clean shell without cloud credentials. The scripts never execute code from the sample histories.

See the [file-map results](position-maps.md), [earlier occurrence-key results](coordinates.md) and [original ingestion measurements](results.md).

## File-map comparison

Run from this evidence branch on Linux x86-64 with Node 24.24, Python 3.12, Git 2.56 and port 9010 free. The scripts require the public fork and sample Git histories, npm dependencies and a checksummed emulator. Both builds enable `SPANNERCG_STABLE_IDS=1`. The control stores literal positions under `/occ1`. The candidate also enables `SPANNERCG_POSITION_MAPS=1` and publishes `/map1`. The setup creates the control schema and adds the nullable map column to the pool before timing either writer.

```bash
set -euo pipefail
git fetch --no-tags https://github.com/vamsiramakrishnan/spannercg.git refs/heads/perf/coordinate-deltas
work=$(mktemp -d)
git worktree add --detach "$work/scg" 96ddbbe692d81a71a43927cbee80bc6cb89f1f83
git worktree add --detach "$work/frozen" 658df00316809d2a2057879ba9905cb99573fc7f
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
# Keep a separate repeat with no ingestion or suite running.
mkdir -p objlogs/supplemental
bash replay/experiment.sh reader >objlogs/supplemental/reader.json
SWAP=1 bash replay/experiment.sh reader >objlogs/supplemental/reader-2.json
python3 replay/read-summary.py --supplemental
bash replay/experiment.sh tests >objlogs/tests.log 2>&1
SPANNERCG_STABLE_IDS=1 SPANNERCG_POSITION_MAPS=1 bash replay/experiment.sh recovery >objlogs/recovery.log 2>&1
# Run each gate independently. Both returned 1 in this experiment.
python3 replay/read-summary.py --gate || echo "Warm gate failed"
python3 replay/report.py --serial --gate
```

Each arm must match its own clean rebuild including the versioned registry fingerprint. The comparison requires identical node IDs, exact positions, ordered payloads, reference multiplicities and normalized digests. Eight rounds alternate which arm runs its reads first. Exact and ranked results include returned coordinates, score and order. Adjacency order is checked directly. Synthetic timestamps are omitted.

In `mutations`, compare `updates` and `typescriptInsertion` separately. The latter isolates TypeScript `fa38120`. `rows` counts full upserts, sparse relocations and logical deletes including cascades. `plannedByTable` counts explicit SDK rows by table and operation before retries. The SDK table totals independently check sparse updates. Count upserts and logical deletes as well to include changes of key. The SDK map counters measure serialized receipt fields. An identity map has zero runs. The replay uses a separate linear decoder over the stored rows and checks a fresh public reader on the large insertion. The serial gate checks only the paired replay and reader samples. The original 100× and strict regression thresholds remain in force.

The serial gate exits nonzero if any correctness check fails, any measured metric regresses or speedup falls below 100× for any of cold, changed, updates and overall. The paired sample contains one trial at each revision for each arm. A slower observation fails that gate even when the timing difference might be noise.

### Warm read probe

Two pooled repositories receive the same 32-way synthetic graph. After publishing and warming search, both writers patch the fixture by moving declarations and sites 28 lines and two columns. Verify the raw stored node and map, then open fresh reader handles and time incoming edges before warming the search shim. The probe verifies pending-reference pagination, including an exact duplicate. It checks every result against the fixture and matches ordered payload digests across arms, excluding synthetic reference IDs and sequence values. Each operation has four warm-up rounds then 200 paired rounds with alternating arm order. Each of four runs starts a fresh emulator. Runs two and four swap the first arm, database initialization order and repository IDs. Times in milliseconds include API execution and decoding. Digest checks and setup are excluded. `sqlCalls` counts SDK database queries in measured rounds. `nativeCalls` counts SDK table reads. Warm exact and ranked searches use the local search shim. Keep these observations separate from the Git history replay.

## Scope and costs

- Six path windows come from five public repositories. There are 35 paired revisions, 4–19 indexed files per snapshot and 49,988 single-file neighbor scopes. This measures one serial writer on a populated emulator. No 50,000-history throughput claim follows.
- Client CPU excludes the emulator and Git subprocesses. SQLite pages include the bounded image cache. RSS comes from a process shared by both arms and cannot establish per-arm memory parity. Planned mutation bytes exclude retries and protocol overhead. SQL counts cover the two stores' query helpers, excluding transactions. BatchWrite requests and groups are measured at the SDK.
- Each operation in the history replay has 48 samples. The reported p99 is the maximum. The synthetic probe is separate and does not cover multi-hop production queries.
- For the preceding comparison, see the [occurrence-key harness](https://github.com/vamsiramakrishnan/spannercg/tree/677b3540a65b5f13509c136fd447394fe5f2dd1a/benchmarks/ingestion). For the earlier baseline, see the [original instructions and data](https://github.com/vamsiramakrishnan/spannercg/tree/e202c2f7f201789b8fa19d0f95bb3204a3bcb644/benchmarks/ingestion).
