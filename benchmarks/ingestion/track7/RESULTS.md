# Does reusing TypeScript call bindings save time?

The writer skipped 2,694 checker lookups. Only eight of those savings required the previous revision. The first answer arrived sooner in two of three TypeScript runs. The latency gate failed, so reuse stays off by default.

## What ran

We compared three writers on three real Git updates with a local Spanner emulator. Each arm ran three times, with order rotated. Each run started with its own published parent and warm writer. The timer covers reading the pinned declarations, Git synchronization, local indexing, publication, opening a fresh reader and answering the first N incoming-edge queries. It excludes setup, later validation and the repeat sweep.

| Arm in the data | Source | Reader |
|---|---|---|
| `rows` | [develop](https://github.com/vamsiramakrishnan/spannercg/commit/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6) | Row storage |
| `segments` | [Track 7 control](https://github.com/vamsiramakrishnan/spannercg/commit/52296376fe77ea07775bf99c5325ec4bc39c018e) | One batch of graph and site segments |
| `demand` | [Binding experiment](https://github.com/vamsiramakrishnan/spannercg/commit/30aa98fa143c5f6efb21c3a7b2d6f91f8e95a797) | Same reader as the control |

The source trees above match the tested trees byte for byte. The subsequent [Unicode ordering correction](https://github.com/vamsiramakrishnan/spannercg/commit/e3ae6c3e2fd17beef5144626a4d8f05af61b03f3) on the fork passed a separate regression test and is outside these timings.

## End to end

These are medians of three round totals in seconds. Each round contains all three Git updates. The last column compares against the previous Track 7 implementation to isolate the writer change.

| Through | Develop rows | Track 7 | Reuse | vs rows | vs Track 7 |
|---|---:|---:|---:|---:|---:|
| Publication | 7.413 | 5.072 | 4.784 | 1.55× | 1.06× |
| First query | 7.584 | 5.221 | 4.923 | 1.54× | 1.06× |
| 100 distinct queries per update | 13.253 | 5.224 | 4.926 | 2.69× | 1.06× |

The 100× budget through the first query was 75.8 ms. Publication alone took 391.1 ms. Subtracting the complete measured resolver time from each candidate round would still leave a median of 3.402 s if all other costs stayed fixed.

| First-parent transition | Indexed files | Rows, ms | Track 7, ms | Reuse, ms |
|---|---:|---:|---:|---:|
| Hono middleware `79bd277 → 26084db` | 19 | 217.6 | 171.2 | 167.3 |
| Hono JSX `ef4f663 → 1821a1c` | 19 | 1,330.2 | 567.7 | 533.1 |
| TypeScript `0b5d008 → fa38120` | 4 | 5,979.9 | 4,518.5 | 4,245.1 |

Per-update medians through the first query need not add to the median round total. Only TypeScript exercised the compiler. The Hono JSX control also moved by 6%, which illustrates the variation in this sample.

| TypeScript round | Control resolver, ms | Reuse resolver, ms | Control through first query, ms | Reuse through first query, ms |
|---|---:|---:|---:|---:|
| 1 | 1,741.4 | 2,018.2 | 4,862.4 | 5,443.6 |
| 2 | 1,485.5 | 1,521.6 | 4,518.5 | 4,245.1 |
| 3 | 1,660.8 | 1,365.7 | 4,487.7 | 3,963.9 |

## What the compiler avoided

The two edited TypeScript test files still sent 14,393 references into the resolver. Of those, 52 lacked a unique matching call. Direct checker lookups fell from 14,341 to 11,647. The new code served 120 of 142 positive call outcomes from inherited local bindings. Another 2,574 calls used a current-program binding. A further 10,696 symbol cache hits occurred after a checker call and cannot be counted as avoided calls.

Clearing just the inherited IDs raised the count from 11,647 to 11,655 with the same graph. The 120 calls shared a small number of bindings. Most of the saving came from checking each eligible name once per program.

The [binding audit](evidence/bindings.json) compared sorted records including duplicate call sites, source coordinates, caller, name, kind, target, resolution method and confidence. All 14,500 parent and 14,512 tip outcomes matched the clean resolver, including 14,334 misses at the tip. The incremental tip carried 119 calls in an unchanged file. A missing target can reflect the selection of only four files. This is parity with the same compiler and extraction rules.

The same audit was repeated with [the two-file patch](https://github.com/vamsiramakrishnan/spannercg/commit/c3810248424c8d15fb40a5e3a31e8d3fb3f6c4c4) over [upstream #120](https://github.com/cloudspannerecosystem/spannercg/pull/120) at `9286065`. The clean build used #120, and its audit output matched this file byte for byte. The end-to-end timings above are from the fork.

## Query latency and limits

| Reader | Cold median, ms | Cold p95, ms | Repeat p95, µs | Repeat p99, µs |
|---|---:|---:|---:|---:|
| Develop rows | 57.0 | 214.7 | 30,949 | 56,408 |
| Track 7 | 45.7 | 62.3 | 34.6 | 149.7 |
| Reuse | 52.3 | 69.9 | 28.5 | 147.5 |

Cold includes opening the snapshot and answering the first query. Each arm has nine cold samples, so nearest-rank p95 is the maximum. The repeat sweep has 900 queries per arm. For TypeScript alone, repeat p95 rose from 17.1 to 26.1 µs and p99 from 88.9 to 106.1 µs. The strict latency gate failed. The identical reader and limited sample make attribution uncertain.

All 27 updates and their parents matched clean builds across six groups of graph, file and registry records. Both segment arms compared 22,344 ordered adjacency lists to full materialization. All neighboring digests matched. An initial 27-writer process exited 137 during setup. We discarded it and used three fresh rounds of nine writers each. Each timed update had 49,991 one-file neighbors plus nine populated trial scopes. The sample covers two real histories on a local emulator. It cannot establish hosted or 50,000-repository performance.

[Raw rounds and summary](evidence/) · [Reproduction procedure](README.md#reproduce-the-binding-trial)

From this directory, run `python3 analyze.py evidence | diff -u evidence/summary.json -` to check the raw records and regenerate the summary offline.
