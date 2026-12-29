# Publishing source locations through file maps

The [file-map writer](https://github.com/vamsiramakrishnan/spannercg/commit/96ddbbe692d81a71a43927cbee80bc6cb89f1f83) measured **1.168× end to end** and **1.274× on updates** against the [literal-position writer](https://github.com/vamsiramakrishnan/spannercg/commit/658df00316809d2a2057879ba9905cb99573fc7f). Both use stable declaration IDs. The strict 100× and latency gates failed. Keep file maps opt-in.

We replayed six windows from TypeScript, Guava, Hono, Zod and Kubernetes, covering 35 Git revisions with 4–19 selected files each. The loopback emulator held 50,000 populated scopes, including 49,988 one-file neighbors. These are five histories. The results do not establish throughput on 50,000 histories, full repositories, hosted Spanner or Omni.

## A 28-line insertion

[TypeScript fa38120](https://github.com/microsoft/TypeScript/commit/fa381208a351c8293d38ea796aed80374e92b87a) inserted 28 lines in three files. The new writer encodes displacements in those files’ existing receipt writes. Each arm also publishes the source bytes and registry records.

| Metric | Literal positions | File maps |
|---|---:|---:|
| Full graph upserts | 14 | 14 |
| Logical deletes | 0 | 0 |
| Location-only updates | 14,098 | 0 |
| Graph mutation groups | 11 | 1 |
| File compactions | 0 | 0 |
| All logical graph mutations | 14,112 | 14 |
| Nonempty maps | 0 | 3 |
| Map runs | 0 | 16 |
| Map JSON bytes | 0 | 430 |
| Graph BatchWrite calls | 3 | 1 |
| Planned bytes including registry | 2,910,417 | 1,390,202 |
| Publication, s | 11.197 | 1.296 |
| End to end, s | 23.059 | 13.799 |

Graph mutations fell 1,008× on this edit. End-to-end time improved 1.67×. These ratios measure different things. Fresh readers in each arm checked 503 nodes, 1,405 edges and 17,218 failed references.

## Serial ingestion

| Metric | Literal positions | File maps |
|---|---:|---:|
| 35 revisions, s | 122.992 | 105.267 |
| 6 initial loads, s | 38.591 | 39.042 |
| 29 updates, s | 84.400 | 66.226 |
| 26 updates with writes, s | 81.756 | 62.971 |
| 3 updates without writes, s | 2.644 | 3.254 |
| Local work including declaration load, s | 71.783 | 65.135 |
| Publication, s | 51.209 | 40.132 |
| Client CPU, s | 137.996 | 115.371 |
| Update p50, ms | 1,592.60 | 1,371.39 |
| Update p95, ms | 8,962.09 | 6,620.96 |
| Overall p95, ms | 19,379.41 | 13,798.56 |
| Cold planned bytes | 17,814,826 | 17,816,458 |
| Update planned bytes | 6,301,213 | 4,420,536 |
| Update graph mutation groups | 60 | 45 |
| Update graph BatchWrite calls | 40 | 35 |
| Update query helper calls | 202 | 197 |
| Full upserts on updates | 2,697 | 4,390 |
| Logical deletes on updates | 499 | 2,192 |
| Location-only writes across 29 updates | 23,295 | 777 |
| File compactions on updates | 0 | 4 |
| All logical graph mutations on updates | 26,491 | 7,359 |
| Final SQLite footprint, bytes | 36,085,760 | 36,089,856 |

The 100× budget was 1.230 s. Even free publication at the measured local cost would cap the full run at 1.89×. Removing a single pair at a time gives a gain range of 1.093–1.255×.

On updates, location-only writes fell 96.66%. The remaining 777 comprise 628 node updates (including sequence changes) and 149 edge updates. Unresolved references had zero sparse updates but 1,693 additional insert/delete pairs. Net graph mutations fell 72.22% and planned bytes fell 29.85%. The mapped run used one more 4 KiB SQLite page.

Sparse updates count actual SDK updates to nodes, edges and references. Logical deletes include cascades. The total counts full upserts, deletes and sparse updates, so a change of key counts as a delete and an upsert. Reordering, file sequence changes, incompatible shifts within a line and compactions can still force individual mutations.

On [Hono 1821a1c](https://github.com/honojs/hono/commit/1821a1c1624d177dd2fc1e371dec00af0e2ded48), one file compacted. Sparse updates fell from 1,994 to 117, but the new keys added 1,541 upserts and 1,541 deletes. Planned bytes **increased** from 390,210 to 781,929. This is the cost of keying references by logical site when the file needs new anchors.

## Query latency

Each cell shows literal → mapped in milliseconds, or the total number of SQL calls. Each history operation has 48 paired samples, so its p99 is the maximum. The separate 32-way fixture has four fresh databases, 200 warmed pairs per operation in each. Warm exact and ranked searches use the local search shim.

| Source | Operation | p50 | p95 | p99 | SQL calls |
|---|---|---:|---:|---:|---:|
| History | exact | 0.646 → 1.010 | 61.246 → 66.171 | 1,671.869 → 94.459 | 8 → 12 |
| History | ranked | 1.535 → 1.407 | 87.320 → 84.864 | 128.278 → 765.351 | 6 → 11 |
| History | callers | 42.456 → 34.973 | 163.046 → 139.676 | 518.216 → 441.603 | 48 → 48 |
| History | outgoing | 36.014 → 34.929 | 95.480 → 122.092 | 1,099.357 → 1,308.967 | 48 → 48 |
| Warm fixture | incoming | 17.498 → 17.646 | 51.214 → 49.815 | 142.634 → 145.581 | 800 → 800 |
| Warm fixture | outgoing | 16.646 → 16.685 | 42.335 → 44.955 | 145.955 → 213.388 | 800 → 800 |
| Warm fixture | pending | 16.113 → 16.335 | 40.209 → 38.320 | 105.186 → 100.633 | 800 → 800 |
| Warm fixture | exact | 0.389 → 0.397 | 1.411 → 1.425 | 3.857 → 4.834 | 0 → 0 |
| Warm fixture | ranked | 0.837 → 0.831 | 2.581 → 2.502 | 8.835 → 4.570 | 0 → 0 |

The first incoming read on a fresh fixture handle took 158.697 → 56.317 ms (median of four). It required one additional SQL call for the map. Across 4,000 warm pairs the SQL and native read counts matched. This does not guarantee equal latency. One map in the file receipt replaced 226 sparse updates. Across the four trials its planned graph payload fell from 30,392–31,527 bytes to 355–360 bytes. Two high control outliers skew the four cold observations. The mapped arm was slower in two trials.

### Separate read repeat

We repeated the same probe on two fresh emulators after ingestion and the suite ended. The 2,000 paired responses also matched. These samples stay separate from the primary run. [Raw repeat](map-repeat.json)

| Operation | p50 | p95 | p99 | SQL calls |
|---|---:|---:|---:|---:|
| incoming | 20.125 → 21.295 | 46.633 → 47.853 | 375.483 → 550.054 | 400 → 400 |
| outgoing | 18.176 → 17.503 | 36.205 → 35.163 | 55.375 → 98.645 | 400 → 400 |
| pending | 17.467 → 18.465 | 41.362 → 35.426 | 66.440 → 72.270 | 400 → 400 |
| exact | 0.454 → 0.432 | 1.516 → 1.252 | 3.497 → 4.330 | 0 → 0 |
| ranked | 0.731 → 0.725 | 2.926 → 2.796 | 5.599 → 4.665 | 0 → 0 |

The first incoming query took 27.051 → 53.077 ms and 38.289 → 47.894 ms on fresh handles (one versus two calls). The repeat improved four of five warm p95s, but incoming p95 and four p99s regressed. The strict gate still fails.

## Correctness and limitations

Both arms matched their local images and independent clean builds at all 35 revisions. The replay reconstructed coordinates directly from stored rows and checked graph payloads, reference multiplicities, source bytes, version-specific registry receipts, publication jobs, fences and every neighbor sentinel. All 192 ordered history read pairs and 4,000 warmed fixture pairs matched. Each run checks pending-reference pagination. All 12 recovery stages passed.

A preliminary build used rank to match repeated names. On fa38120 it compacted two files and still wrote 11,427 individual positions. Matching reference prefixes and suffixes and deriving reference keys from logical sites removed that churn. The [diagnostic](map-diagnostic.json) used different code and is excluded from the final estimate.

The mapped arm was faster on 22 of 35 revisions. The format change targets publication in the timed path. Local work also varied by 6.65 s, so the entire wall-time difference cannot be attributed to the map. Cold loads and the three no-write syncs were slower. The latency and speedup gates are independent of the correctness checks.

One paired observation per revision on a shared host, with alternating arm order. Warm probes and some tests overlapped the replay on separate emulators. Timings are descriptive. CPU excludes emulator and Git subprocesses. RSS is shared across arms. Planned bytes exclude retry and transport costs. Reads assume a stable published graph and a fresh handle after external publication.

See [reproduction](README.md), [revision data](position-maps.csv), [history reads](map-reads.csv), [summary and all failed gates](map-summary.json) and [warm and fresh samples](map-reader.json).
