# SpannerCG change verification

[Design and decision boundaries](design.md) · [Reproduce the graph measurements](affected/README.md) · [Reproduce the compiler comparisons](consumers/consumer-controls.md)

This branch keeps benchmark inputs and results outside the changes under review. The three implementation commits are cumulative, based on [74ada9f](https://github.com/cloudspannerecosystem/spannercg/commit/74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc).

| Review one change at a time | What to check |
| --- | --- |
| [1. Reuse overlapping traversals](https://github.com/vamsiramakrishnan/spannercg/compare/74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc...070623bc30ca887de144d8544853856c389dde90) | Exact JSON parity for cycles, duplicate roots, depth limits and directly changed tests |
| [2. Check a candidate package](https://github.com/vamsiramakrishnan/spannercg/compare/070623bc30ca887de144d8544853856c389dde90...c14ead55192a1f2cee31a1ceb9b7f38d41016516) | Actual compiler bindings, unchanged dependencies and separation of baseline errors |
| [3. Prioritize consumer tests](https://github.com/vamsiramakrishnan/spannercg/compare/c14ead55192a1f2cee31a1ceb9b7f38d41016516...164ace73375b554463255b29a28c6ce5ff08d266) | Traceable selection reasons, stale or missing local indexes, full CI retained |

## A patch release that broke a caller

[Zod 3.23.5](https://github.com/colinhacks/zod/blob/541a862e978f96eb391849a6bf16be84231aa1b3/src/types.ts#L4142) made an array readonly. A [consumer](https://github.com/StefanTerdell/zod-to-json-schema/blob/819447de70076ad106a9a4b911adcb27c3e04ec0/src/parsers/enum.ts#L11) returned the array as a mutable string array. Under TypeScript 5.9.3, checking 3.23.4 produced no errors. Checking 3.23.5 produced exactly one, TS4104 at line 11, column 5. Applying only the [later upstream repair](https://github.com/StefanTerdell/zod-to-json-schema/blob/1d6555ca365960f1a291f8fe36807fae71906c80/src/parsers/enum.ts#L11) cleared it.

**All 187 runtime tests passed before the upgrade, on the failing version and after repair.** Three of 31 test files exercised this function. Their V8 coverage [fed into the command](consumers/ci.json) placed those three [first in the plan](consumers/ranked.json). These are coverage inputs, not independently predicted rankings. The [runtime controls](runtime/runtime-controls.md) ran the original test index with esbuild transpilation, separately from the type checker.

The [indexed result](consumers/zod.json) identifies 28 importing files. It puts `test/allParsers.test.ts` first among 33 graph candidates. The [path-scurry replay](consumers/lru.json) shows seven errors on one consumer revision and zero on the next for the same lru-cache upgrade. These lists can include test helpers. Running all existing CI remains necessary.

[Standalone compiler controls](consumers/consumer-results.json) use disposable package replacements. [CLI results](consumers/verified-final.jsonl) use a compiler overlay. For dirty baselines the CLI reports the original errors and stops checking that consumer. Across 14 comparisons, exit codes, error counts, diagnostic codes and locations matched the applicable control. Eight showed regressions, four were clean and two had failing baselines. One post-upgrade repair is a standalone-only control.

## What changed in traversal cost?

All eight real diffs matched the original CLI's JSON exactly. They covered 331 changed paths across 2,759 indexed files. Dependent lookups fell from 6,376 to 1,182. The sample includes wide diffs and narrow controls selected by source path count. It does not estimate typical change frequency.

| Wide change | Lookups before → after | Median ms before → after | Test paths |
| --- | ---: | ---: | ---: |
| Hono | 3,884 → 262 | 603.73 → 34.03 | 166 |
| Ky | 1,072 → 83 | 115.52 → 10.34 | 0 |
| Zod | 850 → 270 | 148.63 → 55.90 | 197 |
| Hono middleware | 51 → 51 | 1.76 → 2.15 | 8 |
| Synthetic shared module | 66,048 → 513 | 4,304.97 → 31.96 | 256 |

Ky exposes an existing [test directory matching issue](https://github.com/cloudspannerecosystem/spannercg/issues/35). Both algorithms returned no test files there. Hono's narrow control went from 24.14 to 30.53 ms with 190 reads each. The synthetic disjoint control made 512 reads on each implementation.

These are local SQLite traversals on an open index. One warm-up pair preceded ten measured pairs in alternating order. [All input revisions](affected/cases.json), [real timings](affected/real.jsonl) and [synthetic timings](affected/synthetic.jsonl) are included. Indexing the full SpannerCG repository itself exceeded memory here. No public Spanner latency or end-to-end CI savings are inferred.

## Local verification

The build and 47 focused tests passed. A second check applied this change to a local integration of the six earlier SpannerCG changes and passed 79 tests. These runs overlap. The broader CLI and feature run passed 52 tests, skipped ten live Omni checks and failed two daemon tests. Both failures reproduced on the unmodified base. The graph and compiler comparisons used local inputs. Full CI, deployment impact and fleet-wide completeness remain unverified.
