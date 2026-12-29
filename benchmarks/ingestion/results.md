# Git ingestion replay

**The 100× and strict no-regression gates failed.** The result below measures serial Git input through graph and registry commit with stored source, including the first ingest. All 35 candidate publications matched the local graph and independent clean rebuild. The frozen control passed the same checks.

The [control](https://github.com/vamsiramakrishnan/spannercg/commit/cde8c708e242bce976af4d0d4587736feeff1c5b) and [candidate](https://github.com/vamsiramakrishnan/spannercg/commit/f9d48ab460cfa2af6a01e8a5670c66d74df37aef) use Git objects, the same Node declarations and the same compiler settings. The candidate enables semantic IDs. The [fleet follow-up](https://github.com/vamsiramakrishnan/spannercg/commit/3a205afd1a8a4162b0f3580bb8c8883d10bb8076) changes the standalone driver, its tests and documentation. The engine used in the serial measurements is unchanged. Source, ordered nodes, edges, references and registry projections agree across schemes after validating versioned fingerprints separately and mapping IDs through declaration payloads.

## Serial time

| Workload | Pairs | Control s | Candidate s | Control ÷ candidate |
|---|---:|---:|---:|---:|
| All revisions | 35 | 116.822 | 102.035 | 1.14× |
| Cold | 6 | 43.269 | 41.282 | 1.05× |
| All updates | 29 | 73.553 | 60.753 | 1.21× |
| Updates with writes | 26 | 71.405 | 58.583 | 1.22× |
| Updates without writes | 3 | 2.148 | 2.170 | 0.99× |

The entire 100× time budget is 1.168 s. Publication alone took 44.179 s. Even eliminating all local computation would cap the speedup at 2.64× on this run.

The candidate was faster on 24 of 35 pairs. Omitting one pair at a time gives a ratio of 1.120× to 1.176×. The update categories overlap. A previous experiment compared a checkout-based heuristic resolver with a Git-backed compiler. Its 97.43 s denominator and 0.974 s budget belong to that run. Here both arms run the compiler on the same TypeScript window.

| Metric | Control | Candidate |
|---|---:|---:|
| Declarations and local indexing, s | 58.903 | 57.856 |
| Publication, s | 57.919 | 44.179 |
| Client CPU, s | 127.286 | 122.095 |
| p95 all revisions, ms | 15,208.3 | 15,608.2 |
| Cold declarations and local indexing, s | 21.186 | 22.696 |
| Median update without writes, ms | 427.3 | 706.7 |
| Update publication, s | 35.836 | 25.593 |
| Update client CPU, s | 55.812 | 52.486 |
| Median update, ms | 1,339.2 | 981.9 |
| p95 update, ms | 9,014.9 | 6,942.7 |
| Update graph mutation groups | 2,902 | 83 |
| Update graph BatchWrite requests | 131 | 44 |
| Update registry mutation groups | 35 | 35 |
| Update registry BatchWrite requests | 26 | 26 |
| Incoming edges restored | 482 | 0 |
| Update store query calls | 266 | 206 |
| Update planned write bytes | 21,136,503 | 13,481,084 |
| Cold planned write bytes | 17,814,010 | 17,814,586 |
| Git bytes on updates | 2,477,601 | 2,477,601 |
| Final SQLite pages, MiB | 33.54 | 34.41 |

The image cache accounts for 0.81 MiB of compressed payload in the final candidate indexes. The process shared both arms so RSS cannot establish memory parity.

## What changed

The journal served 26 updates. Across patched owners the publisher compared 40,535 previous rows with 42,701 current rows. It counted 25,224 upserts, 21,853 deletions including cascades, and 323 auxiliary operations. Mutation groups can contain many rows.

The [TypeScript commit `fa38120`](https://github.com/microsoft/TypeScript/commit/fa381208a351c8293d38ea796aed80374e92b87a) added 28 lines in three files. Line and column remain part of occurrence keys. Its patch still required 13,809 upserts and 13,505 deletions. Graph mutation groups fell from 476 to 25 on this commit, while publication took 9.91 s versus 9.48 s in the control. This revision determines the overall p95 in both arms.

## Update times by history

| Window | Updates | Control s | Candidate s | Control ÷ candidate |
|---|---:|---:|---:|---:|
| Kubernetes | 2 | 3.760 | 2.999 | 1.25× |
| TypeScript | 2 | 24.223 | 22.551 | 1.07× |
| Guava | 2 | 8.093 | 6.116 | 1.32× |
| Hono router | 8 | 13.225 | 11.602 | 1.14× |
| Zod | 4 | 13.186 | 9.157 | 1.44× |
| Hono helpers | 11 | 11.066 | 8.328 | 1.33× |

## Read performance

| Operation | Control p50 / p95 / p99, ms | Candidate p50 / p95 / p99, ms |
|---|---:|---:|
| exact | 0.76 / 61.88 / 122.47 | 0.67 / 52.48 / 63.99 |
| ranked | 0.95 / 84.62 / 107.75 | 0.88 / 62.01 / 99.34 |
| callers | 29.82 / 77.34 / 121.42 | 26.48 / 64.86 / 127.28 |
| outgoing | 28.53 / 88.21 / 351.95 | 31.42 / 100.13 / 416.72 |

All 192 paired read results matched. Search order and scores are compared directly. Adjacency is sorted by normalized endpoint and payload because physical ID order changes. With 48 observations per operation the reported p99 is the sample maximum.

The strict gate flags the following increases. A single trial cannot isolate host noise. In the raw output, `checkout` measures declaration setup and timer overhead. Both writers read Git objects directly.

`overall.p95Ms`, `cold.index`, `cold.plannedBytes`, `cold.localMs`, `updates.checkout`, `changed.checkout`, `unchanged.ms`, `unchanged.checkout`, `unchanged.index`, `unchanged.cpuMs`, `unchanged.medianMs`, `unchanged.localMs`, `sqliteBytes`, `callers.p99`, `outgoing.p50`, `outgoing.p95`, `outgoing.p99`.

## Correctness and parallelism

- Both builds matched 4,610 of the 4,836 comparable sites with an indexed target. Of 7,901 comparable sites, zero had a wrong target. There were 226 missing in-scope edges. Another 3,065 targets lay outside the selection. All ten checked getter calls resolved when the declarations were present and remained unresolved when excluded.
- All 49,988 neighbor sentinels remained intact. Five real repositories supplied six selected windows of 4–19 files each. The scale figure describes populated emulator scopes. It cannot be extrapolated to 50,000 real histories or hosted Spanner.
- The separate fleet experiment processed 15 commits from three histories in 41.90 s with one worker and 41.70 s with three workers, a throughput ratio of 1.005× (essentially flat). It includes worker startup and uses a separate seeded catalog. All three final digests matched the serial replay.
- An earlier three-worker run aborted in Hono after four attempts to publish concurrent mutation groups on the emulator (gRPC 10). The driver now queues emulator publications within a process. Indexing remains parallel. The one-worker and three-worker times above include queueing and use this change. Hosted Spanner concurrency is untested.
- The separate compiler audit used a physical checkout. Its graph digests match the final five-file and seven-file runs. Both serial and fleet timing ran separately from the validation jobs. Each timing has one observation per revision per arm.
- All 12 recovery stages passed. They include a lost fence, a missing trigger, an interrupted delete, a rejected commit and a repeated recovery. The focused suite passed 295 tests with one Omni-only skip. After the driver change, the fleet unit suite passed four tests, including a new queue handoff test.

## Release blockers

- [ ] Reduce positional churn. Re-run `fa38120` with exact source, positions and duplicate references. Include the read cost of any indirection.
- [ ] Reuse compiler work across cold starts only when the environment is identical. Require zero regressions in the independent checker and measure the remaining 226 missed sites.
- [ ] Repeat serial and fleet runs with separate process memory accounting, larger file sets and a real multi-repository corpus. Require reader latency, CPU, write bytes and local storage parity before enabling the changes by default.
- [ ] Verify supported Omni configurations and repeat crash recovery before any rollout.

See [reproduction and measurement boundaries](README.md), [per-revision observations](observations.csv), [paired reads](reads.csv), [worker observations](fleet.csv), [aggregate metrics](summary.json) and [design decisions](../../docs/ingestion.md).
