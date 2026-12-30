# SpannerCG · Track 9

## What is left when the writer stays warm?

**3.7× through the first answer against rows and 1.9× against the best Track 8 configuration.** The 100× target was not met. All 54 updates agreed with clean rebuilds. No storage format, default or switch changed.

This is the [Track 8 replay](../track8/RESULTS.md) on a different host, so compare ratios and not milliseconds with that report. It uses 1,000 populated scopes instead of 50,000 and the local Spanner emulator. Both sessions ran the harness unmodified with the same flags. In each one the `rows` and `v1` arms use the frozen baseline build, `d164efb`. Only the combined arm uses the build under test. The candidate session ran after the baseline session. The control arms show the drift between them.

| Median of three round totals, ms | Rows | v1 | Combined, baseline | Combined, candidate |
| --- | ---: | ---: | ---: | ---: |
| Local update | 3,762.4 | 3,613.6 | 1,985.3 | 1,044.7 |
| Publish | 1,077.3 | 319.3 | 351.7 | 165.7 |
| First answer | 4,989.1 | 4,001.0 | 2,392.9 | 1,241.9 |
| 100 queries | 9,234.4 | 4,002.9 | 2,395.4 | 1,244.2 |
| Node CPU through 100 | 5,688.1 | 4,346.8 | 2,664.5 | 1,633.9 |

The first two columns come from the candidate session. Rows drifted between sessions. The baseline session measured rows at 4,605.1 ms and v1 at 3,984.3 ms through the first answer. The headline uses that lower figure, which gives 3.71×. Rows within the candidate session give 4.02×. An earlier candidate session, before review fixes, measured 1,256.0 ms and is not recorded here.

Per commit, rows also come from the candidate session, so read `vs rows` against the 4.02× figure.

| First answer, median ms | Rows | Combined, baseline | Combined, candidate | vs rows | vs baseline |
| --- | ---: | ---: | ---: | ---: | ---: |
| 26084db | 170.6 | 117.8 | 48.6 | 3.51× | 2.42× |
| 1821a1c | 877.3 | 405.3 | 301.1 | 2.91× | 1.35× |
| fa38120 | 3,890.7 | 1,855.1 | 897.7 | 4.33× | 2.07× |

The [individual updates](updates.csv) hold every round.

## What changed

| Work | Before | Now |
| --- | --- | --- |
| Read a Git revision | Several `git` processes | Loose and packed objects read in process and checked against their SHA-1. Any unsupported layout goes to `git` |
| Reparse a changed TypeScript file | Whole file | `ts.updateSourceFile` on the edited range |
| Compare a changed file's attached signatures | Two tree-sitter parses | Skipped if the line counts already differ |
| Find same-file value reads | Walk every reader's subtree | Skip text that never spells a target |
| Publish to a segment scope | Claim, progress and completion transactions | One transaction that rechecks the planned head |
| Open a reader | Two new clients, begin and read each time | A shared connection and one round trip per read |

A development trace of 26084db went from 19 remote calls to 8. The recorded updates do not count calls. Fewer calls should matter more when each one crosses a network. That was not measured.

## Why not 100×

The headline control, 4,605.1 ms, allows 46.1 ms for all three updates. The smallest update alone takes 48.6 ms. Local work is 1,044.7 ms, so free publication and reads would cap the gain at 4.4×.

The remaining local work is spread out. Tree-sitter still parses and walks each changed file in full. TypeScript still binds changed files and checks the edited statements. SQLite writes are divided among about twenty statements. A larger gain needs extraction and storage to work on changed functions rather than changed files, for languages where no compiler can certify the boundary of an edit.

## Limits

- Three commits, one host and an emulator. Per-commit figures are medians of three.
- The replay keeps the writer process running. After a restart the first update pays for full parses.
- With default row storage and no switches, a separate check of two runs per build gave 1.2–1.4×. Those runs are not in the recorded updates. Almost all of it came from `fa38120`. Small row updates did not improve.

## Reproduce

Use the [Track 8 setup](../track8/README.md) with `TRACK7_DEVELOP` and `TRACK7_CONTROL` set to a build of `d164efb`:

```bash
cd benchmarks/ingestion/track7
FLEET_SIZE=1000 SPANNERCG_STORED_DIGEST=1 TRACK8_FRESH=1 \
  TRACK8_ARMS=rows,v1,direct+256+digest+cache RESULTS=/tmp/track9 bash rounds.sh
```

To measure the baseline's combined arm, run this from a second checkout of `d164efb`.
