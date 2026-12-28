# Replaying affected tests on real changes

The inputs are eight Git diffs from four projects. For each repository, stage.py examines the last 100 first-parent changes from a fixed tip. It selects the largest change by TypeScript source path count (newest wins ties) and the latest change with exactly one such path. Source means .ts or .tsx under src/ or source/ excluding tests/, test/, *.spec.* and *.test.*. Both algorithms receive **every path** from git diff --no-renames --name-only BASE HEAD, including test files, documentation and deletions. Each graph uses the post-change tree at the exact HEAD for that diff. This selection deliberately exercises overlap and controls. It cannot estimate average PR speedups.

## Reproduce

Start in the extracted benchmark directory with Node 24, Git, Python 3 and a built checkout of the affected traversal PR at ../change. Set NEXT_DIST to its compiled dist directory if it is elsewhere. The target repositories are data only. No installation or scripts run in them.

```sh
python3 stage.py
(cd spannercg && npm ci --ignore-scripts && npm run build)
bash index.sh
node run.cjs > replay-real.jsonl
python3 report.py replay-real.jsonl

node fixtures.cjs
for key in overlap islands; do
  SPANNERCG_PARSE_WORKERS=1 SPANNERCG_NO_STORE_WORKER=1 node index.cjs "$key"
done
SYNTHETIC=1 node run.cjs > replay-synthetic.jsonl
python3 report.py replay-synthetic.jsonl
```

stage.py checks out the baseline SpannerCG commit 74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc. The new traversal is in src/graph/affected.ts (SHA-256 485e5d71e73e4d4817dffa36b590f75a031092fcda5907f0fb11752e301dd633). The supplied measurements used Node 24.24.0, SQLite 3.54.1 on a shared Linux host. The local index uses a single parser worker and no SCIP overlay. The replay script disables resolver parallelism to limit memory. In the original run, some indexes used automatic resolver scheduling.

## What is timed

run.cjs first compares both CLI JSON objects for each diff. Then it uses one open SQLite index for both the per-root traversal extracted from the old CLI and the new helper. One warm-up pair precedes 10 measured pairs in alternating order. Each measurement checks the exact sorted tests and totalDependentsTraversed against the old CLI. Wall times and process CPU times are in milliseconds. The reported speedup divides the two medians. The timings exclude indexing, process startup and database opening. Counts of getFileDependents calls are more stable than timings, which vary under load.

cases.json pins every diff, input path and selection criterion. real.jsonl and synthetic.jsonl contain raw measurements and result digests. indexes/ records the indexer statistics. The synthetic overlap case has 256 changed libraries that feed one hub, 256 apps and 256 tests. In the disconnected case each app and test uses only one library.

## Limits

Ky tests are under top-level test/, which the existing CLI's default path matcher misses. Both versions returned zero test files there. A package removal in honojs/middleware has no reachable dependents in its post-change index. The matching outputs are regression evidence for the traversal, not proof of test selection coverage. Low-overlap cases can take longer. A separate attempt to index SpannerCG itself exceeded available memory, so this sample covers only the four external projects. There were no Cloud Spanner requests or application test runs in the benchmark.
