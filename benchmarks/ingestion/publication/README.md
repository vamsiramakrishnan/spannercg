# Three-transaction Git publication

[One-commit diff](https://github.com/vamsiramakrishnan/spannercg/compare/92860659a8a0dca6a48ca442ab63c9c785cbd150...8771a8625547b572ea481b484a3ab90c4f22ff1c) · [Design](https://github.com/vamsiramakrishnan/spannercg/blob/8771a8625547b572ea481b484a3ab90c4f22ff1c/docs/ingestion.md#publishing-a-bounded-git-update) · [Reproduction](reproduce.md) · [Results](results/results.json) · [Phase timings](results/phases.json)

**1.06× end to end, 1.21× incremental and 1.22× for incremental publication.** Control 9286065 is the previous head of upstream #120. Candidate 8771a86 changes the publication protocol. Both arms use Git objects, extraction facts, stable identity, file maps and the same query implementation.

The 100× budget for this replay is 0.589 s. Publication alone consumed 22.719 s. With that cost unchanged, even eliminating the local stage caps the improvement at 2.59×. The strict latency and speedup gates both failed.

## Final paired replay

| Elapsed seconds | Control | Candidate | Ratio |
|---|---:|---:|---:|
| All 35 revisions | 58.889 | 55.797 | 1.06× |
| Six cold builds | 27.509 | 29.799 | 0.92× |
| All local work | 33.047 | 33.078 | 1.00× |
| All publication | 25.841 | 22.719 | 1.14× |
| 29 updates | 31.380 | 25.998 | 1.21× |
| 26 updates with graph changes | 30.691 | 25.338 | 1.21× |
| Three updates without graph changes | 0.689 | 0.660 | 1.04× |
| 29 update publications | 12.050 | 9.918 | 1.22× |
| 23 single-group publications | 8.488 | 7.223 | 1.18× |
| Three metadata-only publications | 0.386 | 0.391 | 0.99× |
| Three staged publications | 3.175 | 2.304 | 1.38× |
| Client CPU over all revisions | 70.911 | 75.266 | 0.94× |

The candidate completed 18/35 revisions faster. Removing one pair at a time gives 1.03–1.10× overall. Update publication won 18/29 pairs. Cold builds still use the existing protocol. Their time differences, local indexing variation and individual maxima cannot be attributed to fewer writes. [Raw per-revision observations](results/final.jsonl) include local, push, CPU and query intervals.

## Work performed across the 29 updates

| Count or estimated bytes | Control | Candidate | Change |
|---|---:|---:|---:|
| Transaction helpers | 145 | 90 | -37.9% |
| Graph transactions | 58 | 32 | -44.8% |
| Registry transactions | 87 | 58 | -33.3% |
| Graph BatchWrite requests | 35 | 12 | -65.7% |
| Store query calls outside transactions | 171 | 145 | -15.2% |
| Data mutation bytes | 4,408,300 | 4,408,300 | +0.0% |
| Data, registry and metadata mutation bytes | 4,573,900 | 4,569,028 | -0.1% |

The 23 single-group patches share a graph transaction with the epoch and metadata. Three metadata-only revisions also used three transactions. Three larger updates kept a separate fence and stamp. The data row counts match per table and operation on every pair. The candidate moved 2,424,153 estimated bytes from BatchWrite into transactions. Both arms still sent 4,390 graph upserts, 777 coordinate updates and 2,192 deletes including cascades. Mutation estimates are pre-retry application payloads. Actual network bytes and backend billing were outside the measurement.

### Where publication time went

The [interval analysis](replay/phases.py) partitions wall time inside the client push call. Each millisecond is counted once. Store queries, SDK transaction helpers and batch writers span client code, network and emulator processing. A batch interval includes guards and retry delays. Overlap covers time with different active categories. Other time includes local preparation, scheduling, client setup and checkpoint processing. These intervals cannot separate server CPU from client CPU.

| Disjoint wall time in seconds, all updates | Control | Candidate |
|---|---:|---:|
| registry.txn | 2.084 | 1.206 |
| graph.txn | 1.442 | 1.696 |
| registry.query | 2.703 | 2.696 |
| graph.query | 1.087 | 1.210 |
| graph.batch | 2.431 | 1.260 |
| overlap | 1.011 | 0.261 |
| other | 1.293 | 1.588 |

The two largest reductions were registry transactions (2.084 → 1.206 s) and graph batch calls (2.431 → 1.260 s). Graph transaction time increased from 1.442 to 1.696 s as mutations moved into the guarded commit. Registry queries still occupied 2.696 s of the 9.918 s update publication interval. The separate claim and commit databases limit how much the remaining work can be combined.

## Query latency

Each cell shows control → candidate in milliseconds. Identical ordered payloads and SDK counts do not guarantee identical latency. History has 48 pairs per operation, so p99 is the maximum. The fixture has 80 fresh incoming pairs and 800 warm pairs per operation.

| Probe | p50 | p95 | p99 |
|---|---:|---:|---:|
| History exact | 0.52 → 0.55 | 44.14 → 40.68 | 74.57 → 495.74 |
| History ranked | 0.86 → 0.77 | 62.77 → 58.18 | 107.75 → 153.51 |
| History callers | 27.57 → 27.94 | 42.09 → 44.41 | 46.39 → 73.16 |
| History outgoing | 26.68 → 26.37 | 39.79 → 62.12 | 44.44 → 303.03 |
| Fresh incoming | 25.61 → 26.83 | 50.07 → 49.65 | 158.15 → 541.14 |
| Warm incoming | 17.04 → 17.29 | 36.32 → 38.41 | 68.71 → 134.27 |
| Warm outgoing | 16.82 → 16.65 | 34.14 → 37.14 | 118.83 → 56.96 |
| Warm pending | 14.67 → 14.57 | 30.54 → 30.22 | 58.08 → 48.44 |
| Warm exact | 0.49 → 0.47 | 2.55 → 1.92 | 7.11 → 5.55 |
| Warm ranked | 0.69 → 0.68 | 2.84 → 3.06 | 7.93 → 9.48 |

The largest history exact and outgoing samples occurred in Guava. The first exact lookup took 495.74 ms for nine hits with three SQL calls. The final outgoing sample took 303.03 ms for 18 edges with one SQL call. Both builds issued the same total number of calls per operation. The data cannot assign these individual spikes to the writer protocol.

[History reads](results/final.jsonl.reads) · [Fresh and warm results](results/reader-stats.log) · [Independent compiler audit](results/audit.json.gz) · [Recovery log](results/recovery.log) · [Test summary](results/suite.txt)

## Correctness and limits

- Five real Git histories supplied six windows of 4–19 files each. A local Spanner emulator held 12 replay targets and 49,988 single-file neighbors. All neighboring sentinels remained in place. This does not measure 50,000 distinct histories, full repositories, hosted Spanner or Omni.
- Both writers matched the local graph and clean rebuild across six digest groups on all 35 pairs. Graph coordinates, stored source, registry receipts, job, head and fence were checked. All 192 history, 80 fresh and 4,000 warm query pairs agreed.
- In the seven-file TypeScript sample the independent checker found 4,610 matches, 226 missed in-scope targets and 3,065 calls outside the selected scope in both builds. The original audit process stopped with a V8 JIT assertion. An isolated retry completed with the same inputs. Its time is excluded.
- All 14 staged recovery probes passed. The Git writer tests separately exercised a replaced checkpoint, a stolen epoch on a no-op, registry failure after graph commit, a forced takeover and concurrent first batches. The focused suite passed 356 tests and skipped one Omni-only test. Both fleet runs produced the same three terminal graphs over 15 revisions.

## Earlier diagnostic

The [initial replay](diagnostic/summary.json) measured 55.602 → 52.458 s overall, 23.986 → 25.778 s on updates and 9.393 → 8.611 s publishing updates. The update wall-time regression remains relevant. This run preceded the shared first-fence fix and removal of redundant mutation serialization. The serial harness used concurrency one. A [separate two-worker test](results/parallel-fence.txt) exposed a race when two first batches tried to acquire the same fence. It failed before the fix and passed afterward. The final run reversed arm order and repository slots, and captured per-call intervals. These are separate experiments. The request counts reproduced across both runs. The exact elapsed-time ratios are sensitive to run order and scheduling.
