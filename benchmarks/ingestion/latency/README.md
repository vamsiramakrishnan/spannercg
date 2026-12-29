# Latency and incremental ingestion

[Focused diff](https://github.com/vamsiramakrishnan/spannercg/compare/96ddbbe692d81a71a43927cbee80bc6cb89f1f83...92860659a8a0dca6a48ca442ab63c9c785cbd150) · [Design](https://github.com/vamsiramakrishnan/spannercg/blob/92860659a8a0dca6a48ca442ab63c9c785cbd150/docs/ingestion.md) · [Reproduction](reproduce.md) · [Results](results/results.json)

**1.42× end to end, 1.46× on updates. The 100× and strict no-regression gates failed.** The 100× budget for this paired control was 0.764 s. Publication alone still took 23.41 s. Eliminating all local work at that publication cost would cap the gain at 3.26×.

Six windows in five public Git histories supplied 35 revisions, with 4–19 selected files per snapshot. A loopback Spanner emulator held 50,000 populated scopes before the incremental phase. Twelve were real-history targets and 49,988 were one-file neighbors. Both arms used file maps and exactly the same pinned inputs. The control is the preceding PR head. These timings do not measure hosted Spanner, Omni, full repository indexing or 50,000 independent histories.

## Git through committed publication

| Wall time (s) | Previous | Candidate | Speedup |
|---|---:|---:|---:|
| Six initial builds | 37.156 | 26.855 | 1.38× |
| 26 updates with graph changes | 37.449 | 26.166 | 1.43× |
| Three updates with zero graph changes | 1.797 | 0.720 | 2.50× |
| All 29 updates | 39.246 | 26.886 | 1.46× |
| All local work | 49.325 | 30.328 | 1.63× |
| All publication | 27.077 | 23.413 | 1.16× |
| **All 35 revisions** | **76.401** | **53.741** | **1.42×** |

The candidate won 26 of 35 pairs. Removing any one pair gave 1.32–1.47× overall. One large cold TypeScript build accounts for a disproportionate share of the savings, even though both runs made the same 14,500 compiler calls. The six-build median increased from 2.523 to 2.741 s. The update p95 decreased from 5.599 to 2.250 s. Input setup on updates increased from 9.95 to 11.31 ms aggregate. Final logical SQLite size fell from 36,077,568 to 32,788,480 bytes. See [per-revision measurements and digests](results/final.jsonl).

| Work across 29 updates | Previous | Candidate |
|---|---:|---:|
| New checkpoint or maintenance workers | 85 | 0 |
| TypeScript adapter calls | 29,045 | 14,534 |
| Transaction helpers | 174 | 145 |
| Store query calls | 197 | 171 |
| Registry BatchWrite requests | 26 | 0 |
| Graph BatchWrite requests | 35 | 35 |
| Graph upserts / location updates / deletes | 4,390 / 777 / 2,192 | 4,390 / 777 / 2,192 |
| Local time (s) | 28.539 | 16.937 |
| Publication time (s) | 10.706 | 9.949 |

Each candidate writer started one worker during initial indexing, then reused it. Both paths retained checkpointing. The candidate moved small symbol-free registry changes into the fenced commit. Registry receipt writes still occurred. Planned BatchWrite bytes exclude transaction payloads.

On [TypeScript 89f3317](https://github.com/microsoft/TypeScript/commit/89f33179f4362995cc4a9d523e49493f52127b31), requests fell from 14,544 to 141. The 103.15× reduction in adapter calls produced an **8.51×** end-to-end gain, from 6.591 to 0.775 s. Publication on that pair rose from 0.256 to 0.290 s. The preceding 28-line insertion touched the caller files themselves and took 5.599 versus 5.602 s.

## Query latency

Each value is milliseconds, previous → candidate. All ordered payloads agreed. The [history data](results/final.jsonl.reads) contain 48 pairs per operation, so p99 is the maximum. Warm queries in the separate [fixture](results/reader-stats.log) have 800 pairs per operation. Fresh uses 80 new store pairs, with the Node process and emulator already running.

| Probe | p50 | p95 | p99 |
|---|---:|---:|---:|
| History exact | 0.58 → 0.59 | 43.38 → 48.87 | 68.39 → 60.98 |
| History ranked | 0.94 → 0.83 | 74.27 → 59.78 | 107.01 → 469.80 |
| History callers | 28.88 → 28.43 | 57.48 → 51.69 | 108.85 → 299.96 |
| History outgoing | 29.67 → 26.75 | 53.93 → 63.16 | 83.98 → 380.76 |
| Fresh incoming | 35.27 → 22.36 | 61.76 → 62.98 | 182.85 → 285.67 |
| Warm incoming | 17.01 → 17.05 | 38.56 → 34.45 | 130.35 → 83.57 |
| Warm outgoing | 14.94 → 15.44 | 31.50 → 32.58 | 48.51 → 98.67 |
| Warm pending | 14.61 → 14.49 | 26.02 → 26.18 | 54.11 → 40.62 |
| Warm exact | 0.36 → 0.36 | 0.99 → 1.03 | 2.00 → 2.30 |
| Warm ranked | 0.85 → 0.83 | 3.70 → 4.00 | 7.56 → 7.36 |

A fresh incoming lookup returned the 64 exact edges in one SQL call instead of two in every pair. Warm reads and history probes made the same number of SDK calls. The cold join can increase response bytes when many edges share a map. The 380.76 ms Zod outgoing and 299.96 ms Guava incoming samples each fetched one edge on one SQL call. The 469.80 ms TypeScript ranked search included the first search-shim build.

## Tracing

The [separate candidate trace](trace/summary.json) correlated 120 client calls with the emulator handler. Median request-to-first-send inside the emulator was 9.75 ms empty and 11.26 ms for 64 rows, versus 16.32 and 18.50 ms total API time. The slowest 64-row call took 177.80 ms. The emulator took 69.25 ms to its first send and the client recorded a 72.02 ms maximum event-loop tick. These observations can overlap. Neither is an isolated CPU measurement, and the trace cannot explain an earlier uninstrumented outlier.

## Correctness and limits

All 35 pairs matched both their local SQLite images and clean rebuilds on all six digest groups. The replay checked complete ordered query results for 192 history pairs, 80 fresh pairs and 4,000 warm fixture pairs. It verified the published head, epoch, writer fence, completed job and 49,988 neighboring sentinels. The 777 remaining location updates and four file compactions on incremental publication are unchanged.

The [independent compiler audit](results/audit.json.gz) compares named, unambiguous TypeScript calls with declarations inside the sampled package. The narrower five-file scope matched 179 of 257 comparable in-graph calls in both builds. The seven-file scope had 7,901 comparable calls. Both builds matched 4,610, missed 226 in-graph targets and left 3,065 out-of-scope calls unresolved. No compared edge disagreed with the compiler. This preserves the measured coverage and leaves existing gaps. All ten [api.close probes](results/typescript-proof.json) were unresolved in the five-file graph and exact in the seven-file graph.

The [recovery run](results/recovery.log) passed 14 stages. Interrupting the new final transaction rolled back receipts, head and events together. Recovery repaired the missing registry receipt with zero additional graph writes. The [fleet check](results/fleet.jsonl) matched all three final graphs across 15 revisions with one and three workers. Times were 20.62 and 15.46 seconds respectively. That is a concurrency comparison within the candidate.

The [focused suite](results/suite.txt) passed 351 tests. One Omni-only test was skipped. Both strict benchmark gates returned 1.

## Real-history follow-up

The [isolated repeat](histories/summary.json) used the exact Zod outgoing and Guava incoming selectors from the history tails. Both clients read the same tip graph with identical warm SQL per operation. All 400 calls matched the original ordered digests. Each issued one SQL statement and one gRPC call. Each comparison has 100 observations per build on a fresh two-repository pool.

| Probe | API median, ms | API p95, ms | Handler to first send median, ms |
|---|---:|---:|---:|
| Zod outgoing | 34.35 → 33.55 | 61.36 → 60.07 | 28.84 → 28.13 |
| Guava incoming | 33.94 → 32.95 | 61.91 → 63.08 | 28.38 → 28.26 |

The median was dominated by time inside the emulator handler in both arms. The maxima varied in opposite directions across selectors. The extra position lookup was absent in all these cases. This repeat cannot establish latency equivalence or assign the earlier spikes to a specific service component.

Two examples from the [client timeline](histories/samples.jsonl) and [server events](histories/server.txt) illustrate why the trace distinguishes phases. Zod candidate round 55 took 205.05 ms, including 122.54 ms before the request write and 64.69 ms from handler entry to first send. Guava control round 69 took 247.11 ms with 204.56 ms in the handler before first send. The event-loop monitor in the Zod example did not cover the entire pre-send interval. Neither trace measures hosted Spanner.
