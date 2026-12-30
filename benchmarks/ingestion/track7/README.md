# Track 7 • Demand-driven incremental computation

This opt-in prototype separates publication from the derivation of incoming and outgoing adjacency. A second, isolated experiment asks how long the writer can defer TypeScript call binding. Only the first experiment publishes and reads back a complete graph.

## Request and dependencies

With `SPANNERCG_DEMAND=1`, use the existing Git writer and `pushToSpanner({segments:true, storeSource:true})` in a fresh segment scope. Readers explicitly choose the API. A normal segment reader can still open the same root.

```ts
const current = await openDemandSnapshot(graphConfig, registryConfig, expectedSha)
try {
  const calls = await current.getIncomingEdges(id, ['calls'])
  // After a successful publication to the same repository and placement
  const next = await current.next(newSha)
  try {
    const updated = await next.getIncomingEdges(id, ['calls'])
    // For other query families, explicitly hydrate this exact pinned revision.
    const full = await next.materialize()
    try { /* use the normal segment reader */ } finally { full.close() }
  } finally { await next.close() }
} finally { await current.close() }
```

1. The Git path filter discards changes outside the selected input only for non-compiler resolution. TypeScript still sees the entire delta, including hidden dependencies and formerly missing paths. The existing guards for configuration, framework inputs and dependency tables remain in force. The existing extraction cache and publisher retain their responsibilities.
2. The writer records an optional bounded membership bitset for source and target IDs in each changed owner. Both directions matter, since a new caller can live anywhere. The SHA-256 manifest digest covers the hints. CRC32 chooses a bit, never an edge. A collision can add a read. Absent or structurally invalid hints force conservative inclusion. A manifest over the original size limit drops its hints before the normal size checks.
3. The reader pins the committed registry placement and manifest once. It rejects a different expected SHA. At the first lookup it requests the graph and site payloads of candidate owners in a batch. It verifies the digests, joins semantic rows with their sites by ordinal, and builds directional indexes. It never needs source text, retry indexes or FTS for this path. Concurrent requests for the same owner share work. Failed projections do not enter the memo.
4. For snapshots of at most 1 MiB of referenced wire data, the second owner miss batches all remaining graph and site pairs. This bounds sequential reads on small graphs at the cost of a potentially slow individual lookup. Larger graphs stay selective. The threshold is experimental.
5. A successor reuses an already computed projection only for an identical path, graph digest and site digest in this session. It recomputes routing even for earlier misses. An old handle stays pinned. A changed coordinate invalidates the whole owner's projection. A source-body-only change leaves it valid. Explicit full materialization re-reads and checks the entire graph at the same root.

The trust boundary is the existing writer and committed manifest. A validly encoded but incorrect hint from a buggy writer can omit a candidate. Full hydration checks unrelated payloads, duplicates and foreign keys that a lazy read cannot check. The prototype assumes that pinned objects remain available. It has no lease protocol for future garbage collection. It scans at most 1,000 manifest entries per lookup and has no global cache, schema migration or background process.

## Measurement contract

Start with a warm parent writer. Measure declaration input loading, Git sync, durable push, fresh reader creation and sequential incoming lookups on known IDs on one clock. Record elapsed time after 1, 2, 5, 10 and 100 distinct queries. The highest-degree target is first. Other probes include changed and stable answers across the degree range. Then repeat the same list on the same reader. Timings exclude fixture setup, process startup, oracle comparison and full validation. Retained reader timings are separate diagnostics after the fresh and repeat sweeps. A retained reader has already seen the parent query list. Its results do not enter the headline ratios.

Each update is compared with an independent full physical checkout at the same SHA using the same extraction and resolution code from develop. Hashes cover ordered query tuples including metadata, provenance and exact locations. Array serialization normalizes undefined and null. Verify misses and removed targets too. Compare six canonical groups for both local and recovered graphs, including stored source hashes, retries and registry fingerprints. Check jobs, revisions, epochs and segment inventory. Re-read the old handle after advancing. The clean rebuild is an incremental equivalence oracle and can share compiler blind spots with the writer.

The harness keeps 27 independent parent writers in a single Node process. All parents publish before timing any update. Three serial rounds rotate variant order for each revision. RSS is for the whole process. The controls use unmodified develop rows with publication pinning and unmodified eager segments. Each prefix is summarized as the median of three round totals. Per-commit medians need not sum to the median total. Percentiles use nearest rank. Report the slowest follow-up in addition to p95, since one expensive miss out of 100 can disappear in a percentile.

The separate compiler diagnostic in `semantic.cjs` runs only in a disposable local index with remote configuration removed. It temporarily intercepts the TypeScript resolver to park pending calls in memory while the normal writer records provisional misses. A target absent from the compiler program, a file or an import cannot be selected by the existing declaration matcher. Any potentially eligible target forces the whole pending batch, including aliases and negative results. The harness always drains pending work and requires full six-group equivalence. The transient index is unsuitable for recovery or publication. This measures the opportunity for deferral without weakening the main publication fence.

## Reproduce

Use Node 24 with the pinned lockfile, Git, Bash, Python 3 and an isolated Linux host. Run from the patched root. The commands use local loopback databases only. Set CORPUS to an absolute directory containing the existing pinned Git histories in hono and typescript to avoid network fetches. Without it the pinned replay fetcher populates a temporary corpus. The emulator binary used here has SHA-256 `35f6068a20bac22f26ea116d7afc866b9d96b668ed7261c9914285be452d95b9`. The download and archive checksum are in [the develop procedure](../develop/run.sh).

```bash
set -eu
npm ci
npm run build
scratch=$(mktemp -d)
export TRACK7_DEVELOP="$scratch/base" RESULTS="$scratch/results"
git worktree add --detach "$TRACK7_DEVELOP" c1caf1d71aa505d5f2b99cb0cedf515de7f45be6
ln -s "$PWD/node_modules" "$TRACK7_DEVELOP/node_modules"
(cd "$TRACK7_DEVELOP" && npm run build)
export EMULATOR_DIR=/absolute/path/to/emu/bin/cloud_spanner_emulator
cd benchmarks/ingestion/track7
bash tests.sh
mkdir "$RESULTS"
export NEIGHBOR_MANIFEST="$RESULTS/neighbors.json"
REGEN=1 bash fleet.sh bash -ec 'bash run.sh; node verify.cjs after > "$RESULTS/after.json"'
SEMANTIC_ONLY=1 bash run.sh
python3 analyze.py "$RESULTS" > "$RESULTS/summary.json"
```

A quick infrastructure check can use `FLEET_SIZE=1000` on a new emulator. Keep all 27 trial scopes. Do not combine runs or compare that fixture with the 50,000-scope result.

### Paired experiment without endpoint hints

Repeat the three-arm protocol on a new fleet with the original v1 encoding. The harness leaves demand invalidation enabled for Git, disables the optional hint only while publishing both revisions, then uses the same demand reader. A missing directory conservatively selects all graph and site pairs in one call. This tests the trade-off between fetching unrelated owners and paying a second round trip. Each run has its own controls. The first batch attempt crashed in V8 during WebAssembly code reclamation while preparing parent 27, before any timed update. The retry used `--no-wasm-code-gc` in the benchmark process for all three variants. The same flag is used for the optional audit. The routed run used Node defaults for WebAssembly. Do not attribute the difference between runs solely to routing.

```bash
export RESULTS="$scratch/batch"
mkdir "$RESULTS"
export NEIGHBOR_MANIFEST="$RESULTS/neighbors.json"
NO_WASM_GC=1 GRAPH_ONLY=1 EMULATOR_PORT=9091 bash fleet.sh bash -ec 'bash run.sh; node verify.cjs after > "$RESULTS/after.json"'
python3 analyze.py "$RESULTS" > "$RESULTS/summary.json"
```

### Exhaustive adjacency audit

This optional check compares both directions of every node in all six snapshots against the full SQLite reader using strict object equality. It runs separately from performance measurement, on disposable scopes. The earlier sampled query checks against clean physical rebuilds remain enabled.

```bash
export RESULTS="$scratch/audit"
mkdir "$RESULTS"
export NEIGHBOR_MANIFEST="$RESULTS/neighbors.json"
NO_WASM_GC=1 FLEET_SIZE=1000 AUDIT_ALL=1 EMULATOR_PORT=9092 bash fleet.sh bash -ec 'bash run.sh 2 4 6; GRAPH_ONLY=1 bash run.sh 10 12 17'
```
