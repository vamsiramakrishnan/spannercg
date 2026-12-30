# SpannerCG · Track 8

## Which conversions can the writer and reader avoid?

**2.23× through the first answer against develop rows, 1.73× against optimized develop.** The 100× target remains out of reach. Sampled graphs and bindings agreed with clean rebuilds. The strict latency gate failed. Keep the features opt-in. The clearest gain was avoiding repeated TypeScript work. Both Hono commits had worse median time through the first answer than v1.

The two edited TypeScript files contained 14,393 calls. Only 144 reached the ordinary resolver. Even after the compiler skipped the other 14,249, the writer still sent them through a temporary SQLite queue. The new path resolves the extracted calls directly and keeps 14,107 previously failed calls in place after comparing their contents. Those calls dominate this sample. A codebase with fewer misses will benefit less.

The [replay instructions](README.md) give an offline check of the three final rotations.
The measurements refer to the combined fork implementation on top of `2892608`.
The two upstream ports have different bases and have separate correctness checks.
The other experiments below are summaries of development runs.

[Compiler design](../../../docs/function-reuse.md) · [Storage and reader design](../../../docs/graph-blocks.md)

## End to end

The aggregate timings are medians of three round totals, one update per commit in each round. The clock starts with the parent already indexed. It covers declaration inputs, Git synchronization, indexing, source publication, registry commit, a fresh reader and the requested prefix of incoming-edge queries. Query 100 includes the first 99 queries. Each phase has a separate median.

| Across the three updates | Rows | Optimized v1 | Combined | Rows / combined | v1 / combined |
| --- | ---: | ---: | ---: | ---: | ---: |
| Local update, ms | 6,082.4 | 5,836.1 | 2,882.0 | 2.11× | 2.03× |
| Publish, ms | 2,106.9 | 456.2 | 533.6 | 3.95× | 0.85× |
| Through publish, ms | 8,159.7 | 6,292.4 | 3,415.6 | 2.39× | 1.84× |
| First answer, ms | 8,323.9 | 6,445.2 | 3,727.4 | 2.23× | 1.73× |
| 100 queries, ms | 14,377.9 | 6,448.5 | 3,732.7 | 3.85× | 1.73× |
| Node CPU through 100, ms | 9,964.3 | 7,172.1 | 4,793.2 | 2.08× | 1.50× |

The row control and v1 use the same develop build. V1 includes binding reuse and a one-batch demand reader. The combined writer enables function reuse, direct calls, 256 KiB target blocks and the generated digest. It also enables the bounded projection cache. Each first query starts with a fresh cache identity. A separate session measures reuse outside the ingestion clock. The combined run excludes the restart checkpoint, binary columns, worker pool and parallel compression.

| Commit | Rows, ms | v1, ms | Combined, ms | vs v1 | v1 through 100, ms | Combined through 100, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 26084db | 245.7 | 213.6 | 305.2 | 0.70× | 214.6 | 306.7 |
| 1821a1c | 1,506.2 | 655.1 | 774.0 | 0.85× | 656.2 | 774.9 |
| fa38120 | 6,558.2 | 5,663.7 | 2,635.4 | 2.15× | 5,664.6 | 2,636.2 |

Hono 26084db touches no selected source. Hono 1821a1c changes JSX. Only fa38120 runs the TypeScript compiler. The selected windows have 19, 19 and 4 files. Median per-commit times need not sum to the median of round totals.

| Round | Rows, ms | v1, ms | Combined, ms |
| --- | ---: | ---: | ---: |
| 1 | 8,533.7 | 7,023.1 | 4,302.3 |
| 2 | 8,323.9 | 5,152.6 | 3,583.7 |
| 3 | 7,811.3 | 6,445.2 | 3,727.4 |

A 100× improvement on the row control allows **83.2 ms** across three updates. Publication alone took 533.6 ms. At that cost, free indexing and reads would cap the gain at 15.60×. The call to `stageSegments`, including validation, staging and transaction commit, took 80.0 ms. Further work on hashing alone cannot close the gap. Instrument owner serialization, metadata generation and registry transactions separately.

## Query latency

All times below are milliseconds except the last two columns, which are microseconds. Cold includes opening the snapshot. Results for a second session include opening it. Repeats run on an already-open reader.

| Reader | Cold median | Cold p95 | Next revision median | New session median | Repeat p95, µs | Repeat p99, µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Rows | 50.934 | 58.559 | — | — | 28812.80 | 82592.16 |
| v1 | 45.342 | 60.605 | 44.029 | 52.519 | 27.94 | 175.54 |
| Combined | 49.485 | 384.425 | 43.516 | 44.681 | 94.73 | 1850.48 |


| Tip | v1 cold p95, ms | Combined cold p95, ms | v1 repeat p95, µs | Combined repeat p95, µs |
| --- | ---: | ---: | ---: | ---: |
| 26084db | 50.794 | 77.223 | 30.11 | 47.52 |
| 1821a1c | 44.138 | 384.425 | 39.21 | 34.89 |
| fa38120 | 60.605 | 344.594 | 15.76 | 329.31 |

Each arm has nine cold starts and 900 repeat probes. The nearest-rank cold p95 equals the largest sample. Three cold starts per tip cannot establish statistical non-regression. The combined reader reused 42 decoded file projections across three new sessions in a typical round. It still performed fresh authorized reads and verified the bytes. Two candidate starts took 344.6 ms on TypeScript and 384.4 ms on Hono. The first split into 134.1 ms to open and 210.5 ms for the lookup. The second split into 309.8 ms to open and 74.6 ms for the lookup. Both are included. No GC or RPC trace establishes the cause.

### Additional check on fresh sessions

In a separate process after publication, each reader opened a snapshot and answered the same high-degree incoming-edge probe. The two readers alternated order over 60 pairs per tip in a 1,000-scope emulator. Each pair used a fresh configuration identity, then reopened the same tip with the same identity. These are fresh reader sessions in a running process. They exclude writer and process startup costs. All 720 opening answers and 36,000 follow-up answers matched the clean-build probes.

| Reader | Fresh median, ms | Fresh p95, ms | Fresh p99, ms | Reopened p95, ms | Warm p95, µs | Warm p99, µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 | 47.16 | 73.64 | 202.92 | 73.52 | 39.48 | 186.31 |
| Combined | 43.19 | 65.19 | 132.82 | 70.54 | 33.43 | 151.36 |

| Tip | v1 fresh p95, ms | Combined fresh p95, ms | v1 warm p95, µs | Combined warm p95, µs |
| --- | ---: | ---: | ---: | ---: |
| 26084db | 73.64 | 66.32 | 48.42 | 37.08 |
| 1821a1c | 61.10 | 65.74 | 46.39 | 39.64 |
| fa38120 | 74.37 | 53.75 | 26.00 | 22.56 |

The reader-only run improved aggregate fresh p95 by 11.5% and warm p95 by 15.3%. Fresh p95 on Hono 1821a1c still rose by 7.6%. The smaller fleet and separate process change two conditions at once. This run cannot explain the spikes in the end-to-end replay or establish latency parity.

## What the individual experiments established

**1. Function reuse on v1.** In a separate rotation with three fresh emulator instances, the three-commit first-answer median was 9778 ms for rows, 7899 ms for v1 and 4861 ms with function reuse on v1. The last change alone yielded 1.62× against v1. That experiment used an earlier implementation on the old storage format. The final trials also check imported target mappings.

**2. Persistent facts.** Six parent builds ran in independent processes. Six new processes reopened those writers and synchronized the TypeScript change. The checkpoint improved the restarted local median from 7,073.2 to 5,210.0 ms (1.36×). Initial indexing changed from 7,592.9 to 7,693.7 ms. Parent plus restarted local sync improved 1.11×. All three pairs favored reuse on restart. These timings exclude publication and queries. The final checkpoint guard replaces the earlier exploratory measurement. Median compressed cache sizes were 270,825 bytes at parent and 529,344 bytes at tip including prior entries.

The checkpoint includes misses and verifies the parent Git revision, compiler version, ordered program contents, declarations, configuration, safe callback signatures and consulted graph identities. The current TypeScript program still has to be built. Missing or invalid inputs use normal resolution. A documentation-only revision can produce a safe miss at the next restart.

**3. Direct calls.** In two additional local pairs, the pending-reference loader returned 3,417 rows versus 17,810. Median file sync fell from 770 to 459 ms, including extraction-result storage falling from 372 to 106 ms. Matching and updating parked calls took 46 ms. The median complete local time moved only from 2,306 to 2,253 ms. The nested timers do not explain the entire run. Treat the row counts as stronger evidence than any one timing.

| TypeScript on v1 · one trial each | Local, ms | Publish, ms | First answer, ms |
| --- | ---: | ---: | ---: |
| Function reuse | 3,415.2 | 318.7 | 3,799.9 |
| Direct calls | 2,932.5 | 318.2 | 3,332.2 |
| Direct calls and checkpoint | 2,349.9 | 218.8 | 2,622.5 |

Calls go to the same compiler resolver once current declarations exist. SQLite retains exact matching failures outside the changed statement and shifts affected lines. A mismatch rewrites that owner’s failed calls. The optimization still scans prior tuples, constructs current references and serializes changed owners.

**4. Storage granularity.** The following TypeScript screen varied the rolling block target. Actual stored payloads are compressed and base64 encoded. Object counts include the new root. These sizes exclude keys, RPC framing and registry records.

| Raw target | Active objects | Added | New bytes | Read bytes | Stage, ms | Publish, ms | First answer, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 64 KiB | 61 | 26 | 188,420 | 89,164 | 17.1 | 282.1 | 3134.1 |
| 256 KiB | 34 | 18 | 380,276 | 87,468 | 16.2 | 223.6 | 2831.6 |
| 1024 KiB | 29 | 16 | 558,968 | 87,232 | 17.2 | 246.7 | 3020.8 |

The 256 KiB target had the lowest publication time in this screen. The previous small-fragment run held 329 objects and wrote 69,880 bytes. Comparing across hosts cannot establish the speedup. In the final matched TypeScript replay, v1 wrote 677,100 bytes versus 380,032 and read 308,352 versus 87,472 through query 100. Each reader used two segment batches, including the manifest. Smaller Hono files still paid for per-table keys.

**5. Encoding and validation.** Each row below is one complete pass over all three updates. Compare the columns and digest arms to the 256 KiB control in the same storage screen. Worker and cache variants ran in a separate pass. They have no same-pass control.

| Setting | Local, ms | Publish, ms | Stage, ms | First answer, ms | Fresh session median, ms | Read bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 256 KiB | 3,289.3 | 579.6 | 97.7 | 4,060.5 | 63.2 | 185,604 |
| Binary edge columns | 3,548.7 | 730.0 | 102.5 | 4,436.0 | 42.4 | 175,336 |
| Stored digest | 3,021.4 | 524.5 | 79.1 | 3,692.6 | 53.1 | 185,612 |
| Parallel compression | 3,600.9 | 613.0 | 65.2 | 4,347.3 | 48.7 | 185,624 |
| Parallel parsing | 4,161.9 | 756.2 | 120.3 | 5,125.4 | 51.6 | 185,596 |
| Projection cache | 3,363.7 | 507.7 | 60.1 | 4,000.5 | 47.5 | 185,612 |

Binary edge and location columns reduced TypeScript read payload from 87,472 to 77,888 bytes but took longer end to end. Leave them experimental. The generated digest is maintained by Spanner on every mutation. It avoids hashing old payloads on the publication query while retaining checks for corruption and missing keys. The transaction still examines all required keys. This experiment needs a fresh compatible schema. No migration was applied.

**6. Parallel extraction.** The incremental worker pool had the highest local time among the small-edit options in its screen. On a separate larger Hono update, four workers reduced median file synchronization from 2,150 to 1,659 ms and local sync from 3,734 to 3,417 ms. The graph digests agreed in all six runs. This covered 59 modified indexed files and excluded publication. Parallel compression also remains opt-in.

## Held-out histories

One additional rotation used independent clean-checkout oracles for Zod, Guava and Kubernetes. The same selected configuration was applied without retuning. None of these cases exercises the TypeScript compiler setting. These commits test the storage and query paths.

| Commit | Rows, ms | v1, ms | Combined, ms | vs v1 | v1 through 100, ms | Combined through 100, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| a68a1ae | 1,907.4 | 1,133.4 | 867.6 | 1.31× | 1,134.3 | 868.2 |
| 957506d | 1,246.8 | 1,110.8 | 1,010.3 | 1.10× | 1,111.8 | 1,011.4 |
| 61f9bbb | 286.5 | 233.9 | 258.6 | 0.90× | 234.7 | 259.0 |

Kubernetes has only 77 nonempty incoming-edge targets. Five probes cover nodes with no callers and 18 use absent IDs. The sum through the first answers was 2,478.1 ms with v1 and 2,136.5 ms with the candidate (1.16×). This is a single validation round.

## Recommendation

Keep function reuse on v1 as the first change to review. Test direct SQLite reconciliation separately on projects with fewer unresolved calls. Enable persistent facts only for writers that restart often enough to recover the indexing overhead. Keep the block format experimental.

Before changing the default, repeat the reader trial on the same 50,000 scopes with and without the writer active. Capture GC pauses, event-loop delay and individual RPC timings alongside the owner and registry measurements. Require first-answer and warm-query parity per commit, including small changes.

## Validation and limits

- The focused suite passed 154 tests across 21 files, including corruption, missing objects, stale leases, old snapshots, duplicate sites, cache isolation, failure recovery, fingerprint changes and worker ordering.
- The audit independently compared 14,500 parent calls and 14,512 tip calls, including 14,334 misses. It preserved multiplicity, coordinates, caller and target IDs, method and confidence. Two hundred outer bodies were eligible. Direct symbol checks fell from 11,647 to 144 in-process and 11,655 to 144 on restart.
- Two failures found while prototyping now have regression tests. Imported graph targets must match even if the original binding missed. A precomputed hash on patched extraction results must be discarded when the file changes.
- All 99 timed 50,000-scope transitions and 102,500 complete adjacency comparisons passed. Every transition compared writer and published snapshots to clean graph summaries. The audit included unresolved rows, source and file contents, registry fingerprints, old reader isolation and unchanged neighboring scopes.
- The fleet used 50,000 populated emulator scopes at update time, with nine or 27 trial scopes per run. The others were single-file fixtures. Five real histories supplied selected graph windows. This does not measure 50,000 real projects, whole-repository indexing, hosted Spanner or concurrent customer traffic.
- The host was shared. Setup and diagnostics sometimes overlapped. Screens used one pass each. The final three rotations used one database with separate writers and IDs. Compare controls within each experiment. The timing and correctness evidence applies to these cases. Common extractor or compiler gaps can survive an equivalence check.
