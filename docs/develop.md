# Working on SpannerCG in this fork

Branch from `develop` and open one focused pull request back to `develop`. Pick a [team issue](https://github.com/vamsiramakrishnan/spannercg/issues?q=is%3Aissue%20is%3Aopen) and record the owner, proposed experiment and independent reviewer before changing shared code. Keep `main` available for comparison with upstream. Use a separate branch off the upstream base for each contribution sent there.

[Read the illustrated architecture guide](architecture/README.md) for the developer tasks behind the benchmarks, what each experiment changed and how to interpret the results.

## Integration record

The initial integration includes the 40 branch tips present in the fork before `develop`, including `main` at `74ada9f`. The original commits remain in history. All 26 upstream PR heads and seven fork draft heads below are ancestors of the [tested source](https://github.com/vamsiramakrishnan/spannercg/commit/5af31851592f0dabc0a2e6890c31491ec1f4e12e). The following PR numbers refer to [upstream](https://github.com/cloudspannerecosystem/spannercg/pulls) unless marked as fork drafts.

| Work | Decision |
| --- | --- |
| [#111](https://github.com/cloudspannerecosystem/spannercg/pull/111), [#112](https://github.com/cloudspannerecosystem/spannercg/pull/112), [#113](https://github.com/cloudspannerecosystem/spannercg/pull/113), [#114](https://github.com/cloudspannerecosystem/spannercg/pull/114), [#115](https://github.com/cloudspannerecosystem/spannercg/pull/115), [#116](https://github.com/cloudspannerecosystem/spannercg/pull/116) | The six scaling changes already arrive through the ingestion stack. Keep the catalog, pooled graph and delta APIs shared. |
| [#120](https://github.com/cloudspannerecosystem/spannercg/pull/120), [#121](https://github.com/cloudspannerecosystem/spannercg/pull/121), [#122](https://github.com/cloudspannerecosystem/spannercg/pull/122) | Start at #122 (`7783fac`). #120 and #121 are direct ancestors. Keep rows as the default and immutable segments opt-in. Fork drafts #4–7 are already in this history. |
| [#97](https://github.com/cloudspannerecosystem/spannercg/pull/97), [#98](https://github.com/cloudspannerecosystem/spannercg/pull/98), [#99](https://github.com/cloudspannerecosystem/spannercg/pull/99), [#102](https://github.com/cloudspannerecosystem/spannercg/pull/102), [#105](https://github.com/cloudspannerecosystem/spannercg/pull/105) | Preserve affected traversal, compiler checks and diagnostic grouping. Includes fork drafts #1–3. |
| [#103](https://github.com/cloudspannerecosystem/spannercg/pull/103), [#104](https://github.com/cloudspannerecosystem/spannercg/pull/104), [#106](https://github.com/cloudspannerecosystem/spannercg/pull/106), [#107](https://github.com/cloudspannerecosystem/spannercg/pull/107) | Keep focused exploration, exact diagnostic sites and reusable evidence blocks together. |
| [#88](https://github.com/cloudspannerecosystem/spannercg/pull/88), [#89](https://github.com/cloudspannerecosystem/spannercg/pull/89), [#90](https://github.com/cloudspannerecosystem/spannercg/pull/90), [#91](https://github.com/cloudspannerecosystem/spannercg/pull/91), [#92](https://github.com/cloudspannerecosystem/spannercg/pull/92), [#93](https://github.com/cloudspannerecosystem/spannercg/pull/93) | Share publication pinning across catalog reads, stateless hydration, search and pooled consumers. Recheck the graph generation before writing. Restore unrelated targets and retry rows before replacing a rebound owner. |
| [#118](https://github.com/cloudspannerecosystem/spannercg/pull/118) | Keep the scoped prefix reads and both ledger key predicates. Only missing or unsupported cleanup indexes fall back to SQL. Preserve file receipts on denied reads. |
| [#110](https://github.com/cloudspannerecosystem/spannercg/pull/110) and measurement branches | Retain [change review](change-review/README.md), [agent cost](agent-cost/README.md), [bounded reads](design/bounded-repository-reads.md), [push replay](push-replay/README.md) and [ingestion evidence](../benchmarks/ingestion/README.md) with their original controls. |

The seven [fork drafts](https://github.com/vamsiramakrishnan/spannercg/pulls) retain their original review bases. Do not apply them again to `develop`. To check ancestry, fetch the fork and run `git branch -r --no-merged origin/develop`. New branches and later work on the original branches may appear.

## Rollout

1. Test in a fresh scope. Drain earlier writers before using per-caller detail. For an existing catalog add the missing [status columns](../repo-management.md) and `ALTER TABLE symbol_refs ADD COLUMN sites STRING(MAX)` if absent. Run a full SCIP reconciliation for each affected repository. A multi-caller aggregate written before the column exists remains partial and retries until migration. The next unchanged replay after the repair must skip the file.
2. Upgrade all readers before enabling [position maps](ingestion.md). Reconcile the whole scope under one format. Use the decoding APIs to compare exact coordinates and source. Keep Spanner history long enough for attached readers and recovery. Reopen an expired snapshot.
3. The row writer records a rollback timestamp before modifying visible rows. The registry commits first, then the writer marks the graph ready and advances the local checkpoint. A failed final stamp can leave readers on an older generation. Retry the publication and verify both head and attached SHA. Direct SQL can see staged rows.
4. Use a different, empty scope for [immutable segments](graph-segments.md). These require sealed Git input without SCIP and a separate reader. No online collection exists. Roll back by routing to a verified row scope.

## Review criteria

- Run `npm ci`, `npm run build` and `npm test -- --coverage --maxWorkers=2 --minWorkers=1` on a host that supports local Unix sockets. Run storage tests on the emulator and the required Omni suites separately. Record skips and failures.
- Compare a clean rebuild with each published revision. Include symbols, ordered sites, edges, retries, source and catalog receipts. Independently check compiler targets. A match between two writers can preserve the same error.
- Attach raw samples and exact SHAs. Keep cold starts separate from updates and fresh queries separate from repeated queries. Include publication, startup and first result in the end-to-end comparison. Report CPU, peak memory, mutations and retained bytes. Retain failed gates.
- The [paired comparison](../benchmarks/ingestion/develop/README.md) uses selected files from five Git histories on local emulators with 50,000 populated scopes. Repeat on held-out repositories before making any fleet claim.
