# Keep Spanner occurrence keys stable when source positions move

[Review just the coordinate change](https://github.com/vamsiramakrishnan/spannercg/compare/3a205afd1a8a4162b0f3580bb8c8883d10bb8076...658df00316809d2a2057879ba9905cb99573fc7f) · [Design and rollback](https://github.com/vamsiramakrishnan/spannercg/blob/658df00316809d2a2057879ba9905cb99573fc7f/docs/ingestion.md) · [Reproduction and measurements](https://github.com/vamsiramakrishnan/spannercg/blob/perf/coordinate-evidence/benchmarks/ingestion/coordinates.md)

## What changed

A header insertion moves call sites without changing their targets. On [TypeScript fa38120](https://github.com/microsoft/TypeScript/commit/fa381208a351c8293d38ea796aed80374e92b87a), 28 inserted lines caused 13,809 graph upserts and 13,505 deletes under the earlier stable-declaration writer.

This draft separates occurrence identity from source positions under the opt-in `SPANNERCG_STABLE_IDS=1` writer. Edges use a source-order rank per source, target and kind. References use an ordinal per path, owner, name and kind. Positions stay in the existing literal columns. Readers use the same projections and indexes. Replaying a move writes absolute positions. Partial appends merge siblings atomically. Versioned receipts require full reconciliation when switching formats.

Ranks can change after inserting or reordering indistinguishable siblings. Every moved location still requires a physical write. No DDL change is required. The change does not make multi-stage graph and registry publication atomic.

## Review scope

This is a cumulative draft against `main`. It builds on #116 and the earlier series described in #110. The upstream diff includes those commits. The focused comparison above isolates the new change. The graph cleanup and writer predicates in the prerequisites overlap #118 and require reconciliation before merging.

The intermediate layers have separate reviews on the fork. They cover [journal recovery and fencing](https://github.com/vamsiramakrishnan/spannercg/pull/4), [Git inputs, persistent facts and compiler resolution](https://github.com/vamsiramakrishnan/spannercg/pull/5) and [semantic graph deltas and bounded writers](https://github.com/vamsiramakrishnan/spannercg/pull/6). The [earlier replay](https://github.com/vamsiramakrishnan/spannercg/pull/7) compared different declaration schemes. This run holds declaration IDs and compiler inputs constant.

## Evidence

| Workload | Stable declarations | Stable declarations and occurrence keys |
|---|---:|---:|
| Full graph upserts on fa38120 | 13,809 | 14 |
| Deletes on fa38120 | 13,505 | 0 |
| Location-only updates on fa38120 | 0 | 14,098 |
| Publication on fa38120 | 9.70 s | 6.49 s |
| Planned bytes across 29 updates | 13,481,084 | 6,301,213 |
| End to end across 35 revisions | 108.882 s | 105.205 s |
| Ranked read p95 on six history windows | 62.74 ms | 99.80 ms |
| Warm ranked read p95 on the local search fixture | 3.278 ms | 3.612 ms |

The five public histories supplied selected paths, with 4–19 files per revision and 49,988 single-file neighbors on a 50,000-scope emulator. All 35 clean rebuilds and 192 ordered Git-history reads matched. The supplementary warm probe checked 4,000 paired reads with equal statement counts. The focused suite passed 300 tests, with one Omni-only skip. The semantic-mode rerun passed 52 overlapping tests. All 12 recovery stages passed.

The first diagnostic run was flat. The final trial measured 1.035× end to end and 1.063× on updates. The strict no-regression and 100× gates failed. Reader latency equivalence remains unproven.

## Remaining work

- [ ] Review the occurrence key contract, mixed-version behavior and placement of the prerequisite changes.
- [ ] Repeat on hosted Spanner and Omni with a representative working set, more query keys and sustained concurrent readers. Check latency distributions, memory and write cost before considering a default change.
- [ ] Rebase onto the accepted prerequisite changes and rerun CI before marking this ready for review.
