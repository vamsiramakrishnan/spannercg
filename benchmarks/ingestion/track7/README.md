# Track 7 • Demand-driven incremental computation

[Binding experiment results and raw samples](RESULTS.md)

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

## Incremental TypeScript binding experiment

Set `SPANNERCG_TS_REUSE=1` on a sealed Git writer with TypeScript enabled. The gate is independent of the segment reader and has no schema or dependency requirements. There is no shared cache between writers.

### What counts as evidence

For an unqualified direct call, a unique, modifier-free top-level function declaration in a TypeScript external module binds the name locally. The scan allows that declaration and direct calls only. Any additional use disqualifies the name, including an overload, local binding, parameter or shorthand. Syntax errors, declaration files, modules with namespaces, enums, `with` and implicit `arguments` fall back to the compiler. This is intentionally conservative. A function body may change because this proof covers the binding of its name, not return types, method calls or its internal edges.

1. On a cold writer, resolve the first call using the checker. Save only positive local function IDs by path and name. The existing Git and TypeScript input fence limits inheritance to the preceding revision in this writer.
2. On an update, build the current call-site map and repeat the lexical check. Match the current declaration to exactly one graph target using the normal declaration range. The ID must equal the prior ID. If this fails, run the checker. Recreate the reference using the current caller and coordinates. A relocated site never gets a prior line number.
3. Within a single program, other unambiguous direct calls to the same binding can use its first answer, including a miss. Named imports are rechecked in each program. For member calls, ask the checker for the current symbol each time, then memoize the symbol-to-graph mapping by the current compiler symbol object, after alias resolution. Discard all misses and these object keys between programs. The extraction cache, dependency invalidation, ambient hash, module probes and publication protocol are unchanged.

The evidence supports an optimization of bindings in the selected graph. It cannot establish complete TypeScript language coverage. No answer is reused based on an edit offset, a matching function body, a matching call spelling alone, or a guess about the receiver.

### Reproduce the binding trial

Follow the installation and emulator instructions above. For the recorded source tree check out `30aa98fa143c5f6efb21c3a7b2d6f91f8e95a797` from the fork. Keep the unmodified develop checkout at `TRACK7_DEVELOP`. Use new directories for all results.

```bash
export TRACK7_CONTROL="$scratch/prior"
git worktree add --detach "$TRACK7_CONTROL" 52296376fe77ea07775bf99c5325ec4bc39c018e
ln -s "$PWD/node_modules" "$TRACK7_CONTROL/node_modules"
(cd "$TRACK7_CONTROL" && npm run build)
cd benchmarks/ingestion/track7
export RESULTS="$scratch/replay"
mkdir "$RESULTS"
EMULATOR_PORT=9094 bash rounds.sh
python3 analyze.py "$RESULTS" > "$RESULTS/summary.json"
RESULTS="$scratch/bindings" BINDING_AUDIT=1 bash run.sh
SPANNERCG_TS_REUSE=1 bash tests.sh
```

For this experiment, each round starts a fresh emulator with 49,991 single-file neighbors and nine targets. The first attempt with 27 simultaneous parent writers exited 137 before timing any updates. Nine per process bounds memory while preserving all three arms for each commit and the 50,000 populated scopes at every timed update. No timing from the interrupted setup is used. The runner permits a single round number (0, 1 or 2) when starting a new round directory.

With `TRACK7_CONTROL` supplied, the existing JSON keys have the following meanings.

| Raw arm | Writer and reader |
|---|---|
| rows | Unmodified develop rows |
| segments | Unmodified Track 7, one-batch demand reader |
| demand | Current binding prototype, same one-batch demand reader |

The two segment arms use the same encoding without hints. Only the TypeScript transition enables the compiler. Hono is a negative control for timing variation. All arms time the enclosing TypeScript resolver and count direct calls to the checker's `getSymbolAtLocation`. A symbol memo hit still incurred a checker call. Never add it to skipped checker calls. The inner timer excludes work outside the resolver, including creating the program and running invalidation.

The separate audit drops only inherited IDs in a third run to measure marginal reuse. It compares sorted multisets of every resolver answer for the parent and tip, including misses. It uses clean physical checkouts with the previous resolver, preserves multiplicity and adds unchanged-owner calls back to the incremental tip. The same production indexer can share a bug across both paths, so this measures incremental parity.

## Function and fragment replay

From the prototype root with Node 24, the emulator directory and corpus prepared as above, run the following in a new shell. Both controls must point to the same build of the merged fork.

```bash
set -eu
npm ci
npm run build
scratch=$(mktemp -d)
export TRACK7_DEVELOP="$scratch/develop" RESULTS="$scratch/results"
export TRACK7_CONTROL="$TRACK7_DEVELOP" FUNCTION_TRIAL=1
git worktree add --detach "$TRACK7_DEVELOP" 2892608b15fededdd4e2e1875c900a64c134c6f8
ln -s "$PWD/node_modules" "$TRACK7_DEVELOP/node_modules"
(cd "$TRACK7_DEVELOP" && npm run build)
cd benchmarks/ingestion/track7
EMULATOR_PORT=9094 bash rounds.sh
python3 analyze.py "$RESULTS" > "$RESULTS/summary.json"
```

The three rotating arms in this replay are `rows` (develop, default resolver), `segments` (develop, binding reuse, one-batch demand reader) and `demand` (same options plus `SPANNERCG_FUNCTIONS=1` and `SPANNERCG_FRAGMENTS=1`). The first Hono update changes no selected files. The second changes two. Only the TypeScript update runs the compiler. Its bypassed calls plus actual resolver invocations must equal the control's resolver invocations. The resolver timer excludes work before that entry point. The end-to-end timer includes it.

The immutable inventory counts distinct digests per kind. `parts` reports new payloads and their base64 bytes, plus payloads retained inside edited files (`kept`, `keptBytes`). Different kinds can share a digest. Use `added` and `addedBytes` for deduplicated totals including the new manifest. These are stored payloads, excluding RPC framing, keys and registry rows. A smaller payload can still require more writes.

The `read` totals count read batches, requested payloads and the corresponding bytes from snapshot open through query 100. The observer records only the requested digest lists in the timed path. Afterward the inventory check verifies the digest of each payload, rejects references outside the selected revision and sums base64 lengths including the root. Repeated requests count each time.

### When a body can be skipped

`SPANNERCG_FUNCTIONS=1` applies to an in-process transition between two sealed Git snapshots with explicit TypeScript resolution. The previous writer must have recorded the call outcomes. Each edited TypeScript module can change one top-level statement. The supported edits are inside a module-local function with an explicit void result or the final block arrow in a standalone call. Recheck the entire edited statement, including nested callbacks. The caller and coordinates always come from the current reference.

1. Compare compiler options, ordered input files and the complete Git delta, including hidden files. Require unchanged source outside the block, unchanged top-level structure and no syntax diagnostics. Fall back on ambiguous constructs such as escaping assignments, dynamic imports and changed control flow. Both the old and new callback registration call are checked for assertion predicates and never returns.
2. A separate extraction shortcut requires stable IDs, matching pre-resolution facts and a statement that contributes only calls. Re-extract the old and new statements in the parent file scope. Require the old records to agree before shifting the remaining source locations and splicing the replacement. Fall back for declarations, possible value shadows, framework extraction or missing facts. The in-memory cache holds up to eight serialized results of at most 2 MiB each.
3. Revalidate the current declaration IDs and locations outside the statement before reusing an answer. Match the adjusted line, column, caller and name. A missing key restores the ordinary call walk for the file. At most 100,000 call outcomes are recorded per program. The compiler still parses edited files, and the writer reconstructs site rows and rechecks other reference kinds.

### What a fragment contains

`SPANNERCG_FRAGMENTS=1` selects a v2 manifest for an opt-in segment scope. Graph tuples, locations and source have independent content boundaries. The encoder stores line differences so inserting lines need not rewrite all later positions. A rolling hash chooses boundaries and the existing SHA-256 digest identifies each compressed payload. The manifest contains the complete ordered list of fragments and requires no ancestor lookup. The writer still serializes changed owners, verifies referenced digests, stages missing payloads and publishes a new fenced root. Unchanged bytes inside a changed fragment can be republished. A fresh adjacency reader requests node and edge tuples and edge sites. Full materialization verifies and reconstructs all tables and source.

Use a fresh experimental scope with upgraded readers. The new reader understands v1 and v2. A v2 scope keeps its version when the switch is cleared, and old readers reject it. Roll back by routing to a separate verified v1 or row scope. The format can increase key counts, active snapshot size and manifest overhead. Existing limits, including the 4 MiB manifest bound, apply.

### Verify binding outcomes separately

With the same variables and working directory as the function replay, run

```bash
RESULTS="$scratch/bindings" BINDING_AUDIT=1 bash run.sh
SPANNERCG_TS_REUSE=1 SPANNERCG_FUNCTIONS=1 SPANNERCG_FRAGMENTS=1 bash tests.sh
```

The audit records each reference before the reuse decision, including every negative result. It compares a warm writer, the same writer with function reuse disabled and clean physical builds at both revisions. It restores unchanged-file outcomes for the whole-tip comparison. A shared gap in the original compiler integration can survive this test.
