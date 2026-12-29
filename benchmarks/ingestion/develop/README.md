# Develop integration replay

Each trial compared the same [#121 row baseline](https://github.com/vamsiramakrishnan/spannercg/commit/8771a8625547b572ea481b484a3ab90c4f22ff1c) to the [integrated fork](https://github.com/vamsiramakrishnan/spannercg/commit/5af31851592f0dabc0a2e6890c31491ec1f4e12e). The default row writer measured **0.92×** ingestion. The opt-in segment writer measured **1.38×**. Neither trial passed the 100× target and strict no-regression checks.

At 100×, the segment trial’s 40.335 s control gives a 403 ms budget. Candidate local work alone took 23.408 s. At that cost, even instantaneous publication would cap the gain at 1.72×. Including the first read left updates at 1.006×.

The trials ran serially (segments first) in separate loopback Spanner emulators. Each used the [same 35 revisions](../segments/replay/revisions.json) over six windows of 4–19 selected files from Kubernetes, TypeScript, Guava, Hono and Zod. Hono supplied two windows. Each run used the #121 schema with the original segment migration. These Git windows carry no SCIP data, so the optional registry expansion for symbol references was not exercised. Each run seeded 49,988 single-file row neighbors and 12 targets. Updates began only after confirming 50,000 populated scopes. These observations do not measure 50,000 distinct Git histories, entire repositories, hosted Spanner or concurrent fleet load.

## Default rows

Both arms published rows with source and used `CodeGraph.openAttachedFromConfig` before the first incoming-edge lookup. This includes the schema probe and any publication pin. All 50,000 scopes used rows. The extra 41 transaction helpers were all on the graph side (44 → 85). Registry helpers stayed at 76. Reader startup gained two SQL calls per attach for the server timestamp and publication marker. The timings include other sources of variation and cannot isolate the cost of these checks.

| Measurement | #121 | develop | Control / candidate |
|---|---:|---:|---:|
| Git to committed head (s) | 39.244 | 42.692 | 0.92× |
| Publication (s) | 16.964 | 18.589 | 0.91× |
| Local work (s) | 22.280 | 24.103 | 0.92× |
| Writer CPU (s) | 44.247 | 48.037 | 0.92× |
| 6 initial builds (s) | 20.845 | 21.968 | 0.95× |
| 29 updates (s) | 18.399 | 20.724 | 0.89× |
| 29 updates plus first queries (s) | 19.906 | 22.657 | 0.88× |
| 35 ingests plus first queries (s) | 40.982 | 45.171 | 0.91× |
| Client CPU including first queries (s) | 45.136 | 49.093 | 0.92× |
| Estimated graph write bytes | 22,216,716 | 22,216,716 | 1.00× |
| Including registry and metadata (bytes) | 22,421,893 | 22,437,780 | 1.00× |
| Transaction helpers | 120 | 161 | 0.75× |
| Publication SDK reads | 211 | 287 | 0.74× |
| Explicit graph data row operations | 52,731 | 52,731 | 1.00× |
| Open reader mean (ms) | 27.544 | 45.319 | 0.61× |
| First incoming lookup mean (ms) | 22.104 | 25.489 | 0.87× |
| Open and first incoming p95 (ms) | 160.357 | 213.767 | 0.75× |
| Open and first incoming `Database.run` calls | 70 | 140 | 0.50× |
| Update transaction helpers | 90 | 119 | 0.76× |
| Warm incoming p95 (ms) | 30.763 | 41.087 | 0.75× |
| Warm outgoing p95 (ms) | 28.226 | 34.844 | 0.81× |
| Warm exact p95 (ms) | 1.089 | 1.124 | 0.97× |
| Warm ranked p95 (ms) | 14.033 | 13.106 | 1.07× |

Faster in 8/35 paired ingests and 7/29 updates. [Timings](rows/final.jsonl) · [Query probes](rows/final.jsonl.reads) · [Breakdown](rows/phases.json) · [Regressions](rows/results.json)

## Opt-in segments

The [original harness](../segments/replay/run.cjs) compares direct row-store open on #121 to `openSegmentSnapshot` on develop. The latter verifies and materializes a local SQLite graph. Only six scopes populated the segment table. Compare each reader to its own control because the control's opening procedure differs between the two trials.

| Measurement | #121 | develop | Control / candidate |
|---|---:|---:|---:|
| Git to committed head (s) | 40.335 | 29.239 | 1.38× |
| Publication (s) | 16.710 | 5.831 | 2.87× |
| Local work (s) | 23.625 | 23.408 | 1.01× |
| Writer CPU (s) | 51.059 | 45.076 | 1.13× |
| 6 initial builds (s) | 21.343 | 12.812 | 1.67× |
| 29 updates (s) | 18.992 | 16.427 | 1.16× |
| 29 updates plus first queries (s) | 19.996 | 19.868 | 1.01× |
| 35 ingests plus first queries (s) | 41.512 | 33.451 | 1.24× |
| Client CPU including first queries (s) | 51.590 | 48.539 | 1.06× |
| Estimated graph write bytes | 22,216,716 | 3,382,873 | 6.57× |
| Including registry and metadata (bytes) | 22,421,893 | 3,488,785 | 6.43× |
| Transaction helpers | 120 | 105 | 1.14× |
| Publication SDK reads | 211 | 196 | 1.08× |
| Explicit graph data row operations | 52,731 | 345 | 152.84× |
| Open reader mean (ms) | 1.525 | 120.020 | 0.01× |
| First incoming lookup mean (ms) | 32.095 | 0.341 | 94.10× |
| Open and first incoming p95 (ms) | 82.260 | 287.059 | 0.29× |
| Open and first incoming `Database.run` calls | 35 | 105 | 0.33× |
| Update transaction helpers | 90 | 87 | 1.03× |
| Warm incoming p95 (ms) | 33.402 | 0.185 | 180.21× |
| Warm outgoing p95 (ms) | 30.930 | 0.161 | 192.34× |
| Warm exact p95 (ms) | 0.590 | 0.711 | 0.83× |
| Warm ranked p95 (ms) | 10.787 | 10.358 | 1.04× |

Faster in 23/35 paired ingests and 17/29 updates. [Timings](segments/final.jsonl) · [Query probes](segments/final.jsonl.reads) · [Breakdown](segments/phases.json) · [Regressions](segments/results.json)

Updates reused 758 of 953 active digest references. The final roots referenced 1,651,312 bytes out of 3,341,048 encoded bytes retained across six scopes. Old content persists until purge.

## Checks and limitations

See [test results and reproduction](validation.md) for the build, coverage, emulator and environment limits.

- Each trial verified 35 paired publications against local writer state and clean rebuilds, 521 ordered query pairs including repeats, all six canonical payload groups and 49,988 neighbor sentinels. Both formats also matched each other. Canonical comparison omits volatile timestamps and applies existing length limits to indexed strings.
- In a separate [seven-file TypeScript audit](segments/audit.json.gz), both versions matched 4,610 calls, missed 226 in-scope calls and omitted 3,065 out-of-scope calls. [Ten API calls](segments/typescript-proof.json) were checked before and after including their definitions.
- The timer includes Git indexing through publication and checkpoint handling. Ingest plus first query adds two separately timed phases. Cold lookup targets the node with the highest in-degree. Warm p95 uses 114 paired observations per operation, one fixed declaration per window over 19 repetitions after dropping iteration zero. Four of the six outgoing targets have no hits. The strict gate checks the 120-observation series including iteration zero. One run per format with alternating arm order cannot establish stable tail latency.
- Ratios divide the control metric by the candidate metric. Values below one indicate higher cost. Publication SDK reads count `Database.run` and `Table.read` invocations during the push. Write estimates come from the project's mutation builder. Row operations count explicit graph payload rows and delete keys across BatchWrite and successful transactions, including manifests. Row operation counts omit separate metadata and registry transactions, server-side cascades, secondary indexes and retries. They do not measure quota or billing.

## Reproduce

From this directory on the develop branch, `bash verify.sh` recomputes both reports from the raw records and checks cross-run parity. The strict performance gate should return 1 for each trial. That exit code is recorded separately from correctness. `bash run.sh` builds both pinned commits in temporary Git worktrees, fetches pinned public histories, verifies the emulator archive and runs both trials locally. See [the row harness diff](rows.patch) and [build fingerprints](build.sha256).

Use Linux x86-64, Node 24.24.0, Git, GNU patch, curl, tar and Python 3.12.16 for byte-for-byte floating point reproduction. No hosted database is used. The recorded run seeded independent emulators before timing. Reruns will have new job IDs and timings.
