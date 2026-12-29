# Stable occurrence keys in Spanner

The paired test starts with stable declaration IDs in both builds. It changes the representation of edge and unresolved-reference keys, then verifies literal coordinates against clean builds. All times below include durable graph and registry publication on a local emulator unless the row names a specific component.

The [control](https://github.com/vamsiramakrishnan/spannercg/commit/e202c2f7f201789b8fa19d0f95bb3204a3bcb644) and [candidate](https://github.com/vamsiramakrishnan/spannercg/commit/658df00316809d2a2057879ba9905cb99573fc7f) use identical Git inputs, dependency versions, compiler settings and path selections. The 35 revisions cover selected paths from Hono, Guava, Kubernetes, Zod and TypeScript. The six windows contain 4–19 files each. The emulator had 50,000 populated scopes before updates, including 49,988 one-file isolation fixtures. Hosted Spanner and 50,000 separate histories remain untested.

## The 28-line insertion

[TypeScript fa38120](https://github.com/microsoft/TypeScript/commit/fa381208a351c8293d38ea796aed80374e92b87a) inserted 28 lines in three files. The publisher retained occurrence keys across position changes. The writer still publishes exact source bytes. The counts below exclude unchanged rows and distinguish sparse updates from full row writes.

| Metric | Control | Candidate |
|---|---:|---:|
| Full graph upserts | 13,809 | 14 |
| Graph deletions | 13,505 | 0 |
| Location-only updates | 0 | 14,098 |
| Graph mutation groups | 25 | 11 |
| Graph BatchWrite calls | 4 | 3 |
| Planned bytes including registry | 7,351,125 | 2,910,417 |
| Publication, s | 9.704 | 6.491 |
| End to end, s | 16.473 | 12.276 |

The shifted sites still require physical writes. A slot distinguishes repeated occurrences of the same relationship by source order. A new indistinguishable sibling can change later ranks. The stored line and column values always describe the published snapshot.

## Serial ingestion

| Metric | Control | Candidate |
|---|---:|---:|
| All 35 revisions, s | 108.882 | 105.205 |
| Cold, s | 42.345 | 42.616 |
| 29 updates, s | 66.537 | 62.589 |
| 26 updates with writes, s | 64.303 | 60.864 |
| Three no-write updates, s | 2.234 | 1.725 |
| Local and declaration load, s | 60.748 | 60.624 |
| Publication, s | 48.134 | 44.581 |
| Client CPU, s | 145.925 | 132.766 |
| Update p50, ms | 1,162.87 | 1,035.59 |
| Update p95, ms | 8,588.95 | 7,837.96 |
| Overall p95, ms | 16,473.01 | 12,276.31 |
| Update planned bytes | 13,481,084 | 6,301,213 |
| Graph mutation groups on updates | 83 | 60 |
| Graph BatchWrite calls on updates | 44 | 40 |
| Update query helper calls | 206 | 202 |
| Full graph upserts on updates | 25,224 | 2,697 |
| Graph deletions on updates | 21,853 | 499 |
| Location updates | 0 | 23,295 |
| Final SQLite pages, MiB | 34.41 | 34.41 |

The final build measured 1.035× end to end and 1.063× on updates. Its full-run 100× time budget was 1.089 s. The earlier diagnostic run measured 1.000× and 1.040× respectively, before standalone append handling and cleanup. These are separate trials on a shared host. The raw timings are descriptive. The [diagnostic summary](coordinate-diagnostic.json) preserves the earlier results.

## Read costs

All 192 paired history reads matched in order, including positions and search scores. A separate synthetic test warmed both indexes after a 28-line, two-column shift and checked 4,000 additional paired reads against a high-fanout fixture. It also checked duplicate-reference pagination. Each cell shows control → candidate in milliseconds. History p99 equals the maximum of 48 samples. The warmed probe used four fresh databases with 200 samples per operation and arm in each. Placement and first arm alternated between runs. The table pools all 800 samples per arm per operation.

| Source | Operation | p50 | p95 | p99 | SQL calls per arm |
|---|---|---:|---:|---:|---:|
| History | exact | 0.511 → 0.574 | 52.951 → 50.198 | 86.811 → 121.960 | Uninstrumented |
| History | ranked | 1.764 → 1.375 | 62.738 → 99.797 | 192.579 → 122.014 | Uninstrumented |
| History | callers | 36.184 → 38.760 | 115.258 → 74.843 | 132.640 → 117.785 | Uninstrumented |
| History | outgoing | 39.085 → 33.249 | 92.222 → 65.749 | 423.264 → 76.792 | Uninstrumented |
| Warm fixture | incoming | 22.117 → 21.406 | 47.767 → 46.008 | 129.245 → 81.272 | 800 |
| Warm fixture | outgoing | 18.700 → 18.618 | 39.874 → 41.070 | 125.803 → 81.686 | 800 |
| Warm fixture | pending | 18.155 → 18.125 | 35.654 → 36.986 | 63.328 → 58.980 | 800 |
| Warm fixture | exact | 0.530 → 0.527 | 1.831 → 1.550 | 3.973 → 3.065 | 0 |
| Warm fixture | ranked | 0.791 → 0.794 | 3.278 → 3.612 | 5.862 → 6.350 | 0 |

The query text and indexes are unchanged. The warm fixture recorded identical query-helper counts for each operation. Local search uses the warmed shim. This shows parity of query work and results for these probes. It cannot establish latency equivalence for every workload.

For context, the following table shows p95 ratios for each fresh database. A ratio above 1 means the candidate was slower. The run-to-run spread also reflects host and emulator variability.

| Operation | Run 1 | Run 2 | Run 3 | Run 4 |
|---|---:|---:|---:|---:|
| incoming | 0.983 | 1.373 | 1.008 | 0.782 |
| outgoing | 1.083 | 0.905 | 1.057 | 0.953 |
| pending | 0.997 | 1.208 | 0.920 | 0.993 |
| exact | 1.378 | 0.613 | 0.691 | 1.019 |
| ranked | 1.186 | 1.083 | 0.963 | 1.141 |

## Correctness and rollout

- Both writers matched their clean rebuild and local graph for every revision. Raw declaration IDs, source bytes, ordered node payloads, edges, provenance, positions and reference multiplicity matched across arms. Each registry fingerprint matched its own version. All isolation sentinels survived.
- Local checks passed 300 tests, with one Omni-only skip. A second run with semantic IDs forced passed 52 overlapping tests. All 12 semantic-mode recovery stages passed.
- The strict performance gate failed on the 100× target. Slower measured metrics in the history trial include `overall.checkout`, `overall.medianMs`, `cold.ms`, `cold.checkout`, `cold.push`, `cold.plannedBytes`, `cold.p95Ms`, `updates.checkout`, `updates.index`, `updates.localMs`, `changed.checkout`, `changed.index`, `changed.localMs`, `unchanged.checkout`, `exact.p50`, `exact.p99`, `ranked.p95`, `callers.p50`. Keep the format opt-in. Repeat on representative hosted hardware before setting a latency budget.

See the [design and rollback plan](https://github.com/vamsiramakrishnan/spannercg/blob/658df00316809d2a2057879ba9905cb99573fc7f/docs/ingestion.md), [reproduction steps](README.md), [revision-level data](coordinates.csv), [read samples](coordinate-reads.csv), [history summary](coordinate-summary.json) and [warm samples](coordinate-reader.json).
