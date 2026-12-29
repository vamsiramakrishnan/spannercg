# Immutable graph publication on the Spanner emulator

[Design and rollout](https://github.com/vamsiramakrishnan/spannercg/blob/7783face3411a17d3f83f5be607a33d8dcade6ea/docs/graph-segments.md) · [Focused change](https://github.com/vamsiramakrishnan/spannercg/compare/8771a8625547b572ea481b484a3ab90c4f22ff1c...7783face3411a17d3f83f5be607a33d8dcade6ea) · [Reproduction](reproduce.md) · [Combined data](combined.json)

**Paired runs averaged 1.39× for ingestion, 1.27× through the first incoming-edge query.** Cold builds gained 1.67× and updates gained 1.14×. Updates plus the first incoming query were effectively flat at 1.005×. Estimated graph mutation bytes fell by 84.8% overall and 59.1% on updates. Neither the 100× target nor the strict no-regression requirement passed. Use this as an experiment for long-lived readers.

The control is upstream #121 at `8771a86`. The paired runs used [589d156](https://github.com/vamsiramakrishnan/spannercg/commit/589d156bde8dc73656698eee156d63e1238d30fa). The final run used [7783fac](https://github.com/vamsiramakrishnan/spannercg/commit/7783face3411a17d3f83f5be607a33d8dcade6ea) after adding a preflight size check and a purge verification fix. Both use the same Git inputs, stable identities, extraction cache, compiler and source policy. The row writer applies minimal deltas with file position maps. The segment writer stages new compressed content and publishes a registry root. The segment reader downloads the full active snapshot and serves SQLite queries locally.

## Final commit

A separate control-first replay of the PR head produced the following results. It repeats the same 35 Git revisions. We keep it separate from the balanced pair below. [Raw records](confirmation/final.jsonl) · [Queries](confirmation/final.jsonl.reads) · [Results and regressions](confirmation/results.json)

| Metric | Control | PR head | Ratio |
|---|---:|---:|---:|
| Git to committed head (s) | 63.811 | 46.037 | 1.39× |
| Publication (s) | 27.451 | 8.911 | 3.08× |
| Explicit graph data row operations | 52,731 | 345 | 152.84× |
| Graph mutation estimate (bytes) | 22,216,716 | 3,382,921 | 6.57× |
| Updates only (s) | 27.635 | 25.018 | 1.10× |
| Updates including first read (s) | 28.961 | 29.245 | 0.99× |
| Open and first incoming p95 (ms) | 76.708 | 461.770 | 0.17× |
| Repeated incoming p95 (ms) | 42.902 | 0.447 | 96.07× |
| Ingest plus first read (s) | 65.407 | 52.204 | 1.25× |
| Client CPU including first read (s) | 91.533 | 87.465 | 1.05× |

All 521 additional ordered queries matched. The PR head reused 758 of 953 active digest references during updates. The final roots referenced 1,651,644 of 3,341,096 retained payload bytes.

## Paired measurements

Each run used 35 revisions, including six cold builds and 29 updates. Five real Git histories supplied six selected windows of 4–19 files. Each loopback emulator held 50,000 populated scopes during updates. The 49,988 single-file neighbors used the row schema. The 12 replay targets added six more row scopes and six segment scopes. The segment table held just six repositories. This asymmetry can affect timing, especially on the emulator. These data do not measure 50,000 distinct histories, whole repositories or hosted Spanner.

| First arm on first pair | Control s | Candidate s | Overall | Cold | Updates | Ingest + first read |
|---|---:|---:|---:|---:|---:|---:|
| Control | 63.058 | 47.588 | 1.33× | 1.55× | 1.14× | 1.21× |
| Candidate | 67.718 | 46.475 | 1.46× | 1.79× | 1.15× | 1.32× |

Both runs alternated order within each history. Reversal swaps the repository slots as well. The ratios below divide summed control costs by summed candidate costs. Values are mean totals per replay. Ingest plus first read sums two separately timed phases. Validation work between these phases is excluded. Ratios under 1 mean a higher candidate cost. The candidate finished 45/70 pairs faster. Two serial runs cannot establish stable tail probabilities.

### All 35 revisions

| Metric | Control | Candidate | Ratio |
|---|---:|---:|---:|
| Explicit graph data row operations | 52,731 | 345 | 152.84× |
| Git to committed head (s) | 65.388 | 47.031 | 1.39× |
| Local work (s) | 36.467 | 38.130 | 0.96× |
| Publication (s) | 28.921 | 8.902 | 3.25× |
| Writer CPU (s) | 80.050 | 79.170 | 1.01× |
| Open and first incoming query (s) | 1.995 | 6.158 | 0.32× |
| Ingest plus first read (s) | 67.383 | 53.189 | 1.27× |
| Client CPU including first read (s) | 81.033 | 84.654 | 0.96× |
| Graph mutation estimate (bytes) | 22,216,716 | 3,383,039 | 6.57× |
| Including registry and metadata (bytes) | 22,421,893 | 3,488,951 | 6.43× |
| Transaction helpers | 120 | 105 | 1.14× |

The SDK recorded **152.8× fewer explicit graph data row operations**, of which 45,048 control operations came from cold builds. The update-only reduction was 39.4×. An operation counts one submitted row or explicit delete key across BatchWrite and successful transactions, including segment manifests. This excludes registry transactions, separate metadata, server cascades, retries and secondary-index maintenance. A packed segment row can represent thousands of occurrences. This ratio measures neither elapsed speedup nor Spanner mutation quota usage.

The 100× budget per replay is 0.654 s. At the current 38.130 s local cost, free publication caps improvement at 1.71×. With local work eliminated instead, publication alone caps improvement at 7.35×. These bounds apply only to this sample and baseline.

### Six cold builds

| Metric | Control | Candidate | Ratio |
|---|---:|---:|---:|
| Explicit graph data row operations | 45,048 | 150 | 300.32× |
| Git to committed head (s) | 36.967 | 22.129 | 1.67× |
| Local work (s) | 18.718 | 19.376 | 0.97× |
| Publication (s) | 18.249 | 2.754 | 6.63× |
| Writer CPU (s) | 55.585 | 55.622 | 1.00× |
| Open and first incoming query (s) | 0.382 | 1.172 | 0.33× |
| Ingest plus first read (s) | 37.349 | 23.302 | 1.60× |
| Client CPU including first read (s) | 55.756 | 56.718 | 0.98× |
| Graph mutation estimate (bytes) | 17,808,416 | 1,581,262 | 11.26× |
| Including registry and metadata (bytes) | 17,852,865 | 1,604,093 | 11.13× |
| Transaction helpers | 30 | 18 | 1.67× |

### Twenty-nine updates

| Metric | Control | Candidate | Ratio |
|---|---:|---:|---:|
| Explicit graph data row operations | 7,683 | 195 | 39.40× |
| Git to committed head (s) | 28.421 | 24.902 | 1.14× |
| Local work (s) | 17.749 | 18.754 | 0.95× |
| Publication (s) | 10.672 | 6.148 | 1.74× |
| Writer CPU (s) | 24.465 | 23.549 | 1.04× |
| Open and first incoming query (s) | 1.613 | 4.986 | 0.32× |
| Ingest plus first read (s) | 30.034 | 29.888 | 1.00× |
| Client CPU including first read (s) | 25.277 | 27.935 | 0.90× |
| Graph mutation estimate (bytes) | 4,408,300 | 1,801,777 | 2.45× |
| Including registry and metadata (bytes) | 4,569,028 | 1,884,858 | 2.42× |
| Transaction helpers | 90 | 87 | 1.03× |

On the three manifest-only updates the control submitted zero graph data rows. The candidate still wrote three manifests. Ingesting those updates took 0.677 s and 0.815 s respectively. This is a regression for unchanged inputs.

The control sent 12 graph BatchWrites per replay and the candidate sent 0. The project’s mutation builder estimator counts objects inside graph transactions, including manifest rows. Segment metadata is inside manifests, while control metadata is separate. Use the estimate including registry and metadata to compare the complete writes. The estimates omit protocol framing, secondary indexes and backend amplification. The experiment changes compression, representation and transport together. The byte ratio cannot be attributed solely to sharing.

| Window | Updates per run | Control bytes | Candidate bytes | Byte ratio | Publish ratio | Ingest ratio |
|---|---:|---:|---:|---:|---:|---:|
| kubernetes | 2 | 52,575 | 40,438 | 1.30× | 1.17× | 1.14× |
| typescript | 2 | 1,445,341 | 706,284 | 2.05× | 2.54× | 1.12× |
| guava | 2 | 208,505 | 142,920 | 1.46× | 1.52× | 0.89× |
| hono | 8 | 1,287,870 | 224,828 | 5.73× | 1.63× | 1.11× |
| zod | 4 | 1,265,194 | 550,016 | 2.30× | 2.53× | 1.48× |
| helpers | 11 | 148,815 | 137,291 | 1.08× | 1.42× | 1.07× |

Each change to a small owner can replace an entire file segment. The row writer can win on very small deltas. Even an update without changed graph data creates a new manifest because it binds a specific job and epoch.

## Direct evidence of sharing

To isolate sharing from compression, compare the same compressed format with all active payloads rewritten on every update. This would have required 5,485,292 encoded bytes per replay. The writer submitted 1,777,298, including manifests, avoiding 67.6% of that payload. This is byte accounting. The experiment did not time a third implementation that rewrites every object.

The counts below sum both update runs. A reference is one distinct digest per type and revision. Reuse means the digest already existed in the same repository. Encoded payload bytes exclude row keys and registry mutations.

| Type | References | Reused | Newly stored | Reuse | New payload bytes |
|---|---:|---:|---:|---:|---:|
| Graph | 616 | 512 | 104 | 83.1% | 1,389,160 |
| Sites | 616 | 500 | 116 | 81.2% | 386,472 |
| Body | 616 | 504 | 112 | 81.8% | 1,557,888 |

6/58 updates wrote only the manifest. Update manifests occupied 221,076 encoded bytes. At the end of one replay, the six segment scopes averaged 3,341,214 bytes retained in total against 1,651,492 bytes referenced by their final roots (2.02×). These are payloads, not billed database sizes. The format retains superseded objects and staged orphans until purge.

## Publication profile

Disjoint wall seconds inside the 29 update publications, averaged across runs. SDK intervals include the client, transport and emulator. Overlap counts time in concurrent categories once. Other includes local encoding, setup and checkpoint handling. No server CPU attribution is implied.

| Category | Control | Candidate | Change |
|---|---:|---:|---:|
| registry.query | 2.980 | 0.694 | -2.286 |
| registry.txn | 1.387 | 1.545 | +0.158 |
| graph.query | 1.837 | 0.699 | -1.138 |
| graph.txn | 1.246 | 0.757 | -0.490 |
| graph.batch | 1.265 | 0.000 | -1.265 |
| overlap | 0.301 | 0.623 | +0.322 |
| other | 1.656 | 1.830 | +0.174 |

## Reader latency

Each percentile is control → candidate in ms. The cold operation includes handle creation, registry lookup, object reads, hash verification, SQLite materialization and the query where applicable. The first exact lookup is measured after that open. Its sample is small. Each arm reuses its own final reader and queries a single declaration per window 20 times. The fresh lookup targets the most referenced node (9–141 results). Repeated incoming probes return 1–7 results and four of the six outgoing probes return zero results. The repeated search samples include the first ranked lookup, which may initialize search state in the control. Avoid inferring a cache speedup by comparing fresh with warm timings. Compare the two writers within each row.

| Query | Pairs | p50 | p95 | p99 |
|---|---:|---:|---:|---:|
| Open and first incoming | 70 | 39.99 → 134.26 | 141.51 → 397.67 | 372.80 → 500.84 |
| First exact on open reader | 12 | 45.76 → 0.50 | 461.48 → 6.43 | 461.48 → 6.43 |
| Repeated incoming | 240 | 29.86 → 0.12 | 52.03 → 0.49 | 174.32 → 2.10 |
| Repeated outgoing | 240 | 29.09 → 0.05 | 59.78 → 0.27 | 363.45 → 1.15 |
| Repeated exact | 240 | 0.40 → 0.40 | 15.27 → 1.22 | 54.29 → 2.40 |
| Repeated ranked | 240 | 0.67 → 0.61 | 25.56 → 13.25 | 84.30 → 19.78 |

### After warmup

[Excluding iteration zero](warm.json) on each final handle removes first-use search work. Each control run issued 11 SQL calls and six native reads on the first ranked iteration, then zero on the remaining 19 iterations. The table reuses a subset of the probes above.

| Query | Pairs | p50 | p95 | p99 |
|---|---:|---:|---:|---:|
| Incoming | 228 | 29.65 → 0.12 | 52.05 → 0.49 | 174.32 → 2.10 |
| Outgoing | 228 | 29.08 → 0.05 | 65.48 → 0.24 | 363.45 → 1.15 |
| Exact | 228 | 0.38 → 0.40 | 2.00 → 1.23 | 7.58 → 2.40 |
| Ranked | 228 | 0.64 → 0.59 | 13.36 → 13.25 | 20.05 → 16.54 |

On average the segment reader spent 175.35 ms opening and 0.59 ms on the actual incoming query. The control took 2.03 ms and 54.97 ms respectively. Opening includes all three round trips, verification, decompression, SQLite loading and FTS construction on the segment path. These measurements isolate open from lookup but do not separate network time from local hydration.

A new segment reader pays three strong reads on these nonempty graphs. The row reader serves the first incoming lookup in one SQL call. Warm segment queries make no Spanner calls. Terminal snapshot SQLite files occupied 11,632,640 logical bytes across all six readers per run, excluding source buffers and JS overhead. The writer SQLite footprints were 32,786,432 and 31,922,176 logical bytes.

## Correctness and scope

- Every published pair matched its writer and clean checkout on canonical nodes, edges, retry rows, files, source and registry receipts. Canonical comparison omits volatile timestamps and applies the existing length limits to indexed strings. Across the two balanced runs, all 1,042 ordered query pairs matched. The harness checked job, epoch, root integrity, neighboring sentinels and absence of duplicate row projections.
- The [independent TypeScript audit](results/audit.json.gz) used the separate seven-file supplement. It found 4,610 matches, 226 unresolved in-scope calls and 3,065 calls outside the selected graph in both arms. The [targeted test](results/typescript-proof.json) checked ten API calls with their defining files omitted and then included.
- [Test results](tests.txt) cover failure before registry completion, takeover, repeated SHA with changed source policy, damaged objects, exact source positions, tie ordering and shared-scope cleanup.
- [Primary observations](results/final.jsonl) · [Primary queries](results/final.jsonl.reads) · [Reversed observations](reversed/final.jsonl) · [Reversed queries](reversed/final.jsonl.reads) · [Primary analysis](results/results.json) · [Reversed analysis](reversed/results.json)
