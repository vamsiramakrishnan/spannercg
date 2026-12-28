# What breaks if I change this API?

**SpannerCG design proposal · 28 December 2026**

[Current CLI](https://github.com/cloudspannerecosystem/spannercg/blob/74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc/src/bin/codegraph.ts#L3401-L3556) · [User guide](https://github.com/cloudspannerecosystem/spannercg/blob/74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc/using-spannercg.md#L224) · [Runtime counterexample](https://github.com/cloudspannerecosystem/spannercg/issues/37) · [Consumer discovery](https://github.com/cloudspannerecosystem/spannercg/pull/93)

## Decision

Approve two independently useful changes. First, let `affected` reuse work across changed files while preserving its output. Second, let a developer check a proposed npm package against the TypeScript projects they name. Run the second feature locally and only on request. Keep the existing CI suite authoritative.

The guide asks what breaks when someone changes `ReservationService.release`. Suppose an SDK makes its second argument mandatory. One service calls it with a single argument, another already supplies two, and a third has a broken build on its current version. A list of references cannot distinguish these cases. The reviewer needs one actionable failure and an honest account of the rest.

| Consumer | Installed → candidate | Evidence in this example | Next action |
| --- | --- | --- | --- |
| checkout | 2.4 → 3.0 | Clean baseline, new TS2554 at `reserve.ts:41` | Update that call, run its nearest tests, check again |
| invoicing | 2.3 → 3.0 | Both type checks clean and the package resolved | Exercise runtime behavior in CI |
| refunds | 2.4 → 3.0 | Baseline already fails | Repair the baseline or reproduce on a clean revision |

This is an upgrade rehearsal. A consumer pinned to 2.4 keeps running 2.4 after the producer merges. The result says what happens **if that checkout adopts the candidate**. It makes no assertion about production traffic.

## 1. Pay once for shared dependencies

Today the CLI starts a fresh breadth-first search for every changed file. A diff that touches 256 exports behind one shared module can expand the same module and its callers 256 times. Each expansion can cost a database round trip.

Seed one FIFO with the distinct changed sources at depth zero. Include directly changed tests even at depth zero. Stop at matching tests and respect the existing depth and filter. Fetch each expanded file's direct dependents at most once in this invocation. Never reuse across repositories or commands.

**The subtle compatibility case is the count.** With changed files A and B, the edge A → B contributes B to `totalDependentsTraversed`. A cycle A → X → A with only A changed must exclude A. A single visited set loses this distinction. Keep the first two distinct origins reaching a file in breadth-first order. At most one can be the destination itself, so a third origin cannot add a shorter qualifying path. Reuse adjacency for the second traversal. Work is linear in the reached graph, with at most two visits per file. Preserve the order and multiplicity of `changedFiles` and the sorted test set.

Compare to the old traversal on small directed graphs with cycles, converging paths, duplicate inputs, cross-root edges, changed tests and exact depth boundaries. Count lookups as a deterministic regression test. Keep timings out of pass/fail assertions. Leave test matching and selection metadata to [#49](https://github.com/cloudspannerecosystem/spannercg/pull/49) and [#69](https://github.com/cloudspannerecosystem/spannercg/pull/69).

## 2. Rehearse an upgrade without changing a checkout

```sh
spannercg verify-change ./sdk/package ./checkout ./invoicing ./refunds --json
```

The candidate directory contains the package as it would be consumed, including its manifest and declarations. It may come from an uncommitted local build. Each consumer supplies its own tsconfig and installed dependencies. CI can materialize these from pinned revisions and lockfiles. The command installs nothing and runs no package scripts. The caller chooses the allowed checkouts. A bounded registry search can suggest projects but cannot establish that the list is exhaustive.

1. Resolve the package identity and the installed version per consumer. Check the lock entry when present. Reject ambiguous or unsupported layouts explicitly. Keep the same consumer sources, compiler, project options and remaining dependencies across the two runs.
2. Ask TypeScript to check the installed project without emitting files. Record which consumer files actually bind to the package. A similarly named import or a matching manifest alone cannot prove a binding.
3. Mount the complete candidate package at the installed package path in the compiler's file view. Replace that subtree, including its manifest. Removed declarations must disappear. Let TypeScript resolve subpaths, re-exports, overloads and generic constraints itself.
4. Check again. Keep the diagnostic code, relative file, line, column and message for new errors. Report a dirty baseline, an unbound package, unsupported configuration or unavailable input as unknown. Continue with the next project if one fails.
5. Report each consumer separately. Put repair locations and tests in the same machine-readable result so an agent can update a call site and rerun the same command. Make the aggregate result distinguish an observed regression, insufficient evidence and a clean type check.

**Why this boundary?** Textual signature diffs miss inferred types and re-exports. Rebuilding every downstream checkout runs arbitrary build steps and changes unrelated dependencies. A compiler overlay tests the public package surface against the existing consumers. It does not simulate a fresh dependency solve. A changed runtime implementation can still pass type checking.

## 3. Turn evidence into a repair order

Start with the consumer files that need editing and the files that imported the package. Use the local indexed graph to walk towards tests. Prioritize tests covering a failure site, then those associated with other bindings. Let CI supply per-test coverage and previous failure data when available. Keep the reason for each choice. Stable path ordering breaks ties. Evidence may add tests or change their order, never erase a graph match.

Run this as advice alongside full CI. The list can miss reflection, generated sources, dynamic imports and unindexed files. Missing graphs, bounds or stale evidence must remain visible. Even an empty list leaves full CI in place. A caller can review the diagnostic, patch its own checkout and repeat verification. The command does not push edits or launch tests.

## Evidence and release gates

| Question | Experiment | Decision rule |
| --- | --- | --- |
| Does sharing a traversal change results? | Differential tests and real diffs on the same frozen index | Exact test set and dependent count, one lookup per expanded file at most |
| Where is it faster? | Same roots and depth, alternating runs, warm local index, median and query counts | Publish shared and disjoint cases. Separate traversal, indexing and process startup |
| Did the upgrade cause the failure? | Check real consumer source against the installed version, a compatible artifact and an incompatible artifact | Show the compiler diagnostic. Require a clean baseline. Verify a repaired consumer passes |
| Can CI do less work? | Shadow the existing suite and replay known regressions | Measure missed deterministic failures, time to first actionable failure and total CPU including verification and fallbacks. No test suppression in this rollout |

The exploratory 769-file fixture reduced 66,048 lookups to 513 and median traversal time from 3,222 ms to 24 ms. On disjoint paths both variants issued 512 lookups. These are prototype measurements on local SQLite. Neither figure predicts fleet-wide CI savings or hosted Spanner latency.

## Review and rollback

Review the traversal, the opt-in verifier and the test ordering separately. Each change should carry its own tests and reproduction steps. No shared schema change, new service, mandatory compiler download or automatic CI gate is needed. Existing commands keep their behavior. Omitting the new command disables verification. The traversal can be reverted independently once callers are detached.

The first boundary is deliberate. A caller can check the TypeScript consumers it can read today. Extending to another ecosystem requires an equivalent artifact replacement, positive proof that a consumer used it and a reproducible baseline. Widening discovery requires repository authorization and revision checks. Enabling selective CI requires independent shadow evidence. These are separate decisions.
