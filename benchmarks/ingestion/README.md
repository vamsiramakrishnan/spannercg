# Replay Git ingestion on the loopback Spanner emulator

Compare two independent writers using the same pinned Git objects, selected paths, compiler inputs and source storage. Keep the history serial in each arm. Measure from index setup or sync through graph, registry and job commit. Alternate which arm goes first. Validate the published rows, complete physical rebuild, declaration targets and neighbor isolation outside the timer. Use a clean shell without cloud credentials. The scripts never execute code from the sample histories.

See the [measured results and release blockers](results.md).

## Reproduce

Run on Linux x86-64 with Node 24.24.0, Git 2.56.1, Python 3.12 and a free port 9010. Start from a clone of `vamsiramakrishnan/spannercg` with the fork branches fetched. Run the block from its root. The serial engine is `f9d48ab460cfa2af6a01e8a5670c66d74df37aef`. The fleet rerun used `3a205afd1a8a4162b0f3580bb8c8883d10bb8076`, which only changes the worker driver, its test and documentation. The evidence branch adds the benchmark files. This creates isolated worktrees and downloads public dependencies, public Git objects and the emulator. All database calls use loopback. The control tree is the Git-object implementation in PR #5.

```bash
set -euo pipefail
work=$(mktemp -d)
git worktree add --detach "$work/scg" origin/perf/ingest-evidence
git worktree add --detach "$work/frozen" cde8c708e242bce976af4d0d4587736feeff1c5b
cd "$work"
cp -r scg/benchmarks/ingestion replay
mkdir corpus emu objlogs
git -C scg diff --exit-code 3a205afd1a8a4162b0f3580bb8c8883d10bb8076 -- src scripts package.json package-lock.json __tests__
(cd scg && npm ci && npm run build)
ln -s ../scg/node_modules frozen/node_modules
ln -s ../scg/node_modules replay/node_modules
(cd frozen && npm run build)
node replay/fetch.cjs
node replay/fetch.cjs --check
curl -fSL https://dl.google.com/dl/cloudsdk/channels/rapid/components/google-cloud-sdk-cloud-spanner-emulator-linux-x86_64-20261223164614.tar.gz -o emu.tar.gz
echo "55084bdafec6d762a1d4e93b0d91f8dcc4fa37e3ef1e6bd1d8a95e8f646dda0d  emu.tar.gz" | sha256sum -c -
tar -xzf emu.tar.gz -C emu
bash replay/experiment.sh tests >objlogs/tests.log 2>&1
bash replay/experiment.sh recovery >objlogs/recovery.log 2>&1
bash replay/experiment.sh replay 2>&1 | tee objlogs/final.log
bash replay/experiment.sh extended >objlogs/extended.log 2>&1
(cd replay; . ./env.sh; node typescript-proof.cjs ../objlogs/final.jsonl ../objlogs/extended.jsonl) >objlogs/typescript-proof.json
(cd replay; . ./env.sh; node audit.cjs) >objlogs/audit.json
bash replay/experiment.sh fleet
python3 replay/report.py >objlogs/summary.json
python3 replay/report.py --gate
```

Run the entire block. The test suite uses shell exit status. The reporting gate exits nonzero for a failed correctness assertion, any measured regression or a speedup below 100× for cold, changed, all updates or the aggregate. Each observation has one paired trial. The strict gate detects slower observations, without establishing statistical significance or equivalence. Monitor host load and repeat with fresh databases before making a production forecast.

## Reading the evidence

- Six path windows come from five public repositories. There are 35 paired revisions, 4–19 indexed files per snapshot and 49,988 single-file neighbor scopes. This measures one serial writer on a populated emulator. No 50,000-history throughput claim follows.
- Compare all six projections by digest against each arm's own rebuild. Normalize identity across schemes by the complete ordered node payload, then substitute the corresponding identity at every edge and reference endpoint. Require exact file contents, paths and independent version-specific fingerprints. Generated timestamps and synthetic reference sequence values are excluded.
- Check the seven-file TypeScript tip separately. The independent program runs on a physical checkout with installed type roots. It checks static declaration targets for named calls with one unambiguous project declaration. It excludes dynamic dispatch and unsupported calls. The benchmark's Git compiler sees the pinned Node declarations in both arms.
- Each final window gets eight repetitions per read. Exact and ranked reads include order and scores. Adjacency results are compared as multisets since the storage order includes the versioned ID. The p99 of 48 observations is the maximum. The four operations do not cover multi-hop production queries.
- Client CPU excludes the emulator and Git subprocesses. SQLite pages include the bounded image cache. RSS comes from a process shared by both arms and cannot establish per-arm memory parity. Planned mutation bytes exclude retries and protocol overhead. SQL counts cover the two stores' query helpers, excluding transactions. BatchWrite requests and groups are measured at the SDK.
- The separate fleet trial compares one and three workers for three independent histories. It includes startup, placement and all 15 commits per arm. Check order, committed heads and final digests against serial replay. Its registry is separately seeded with 1,000 entries. In emulator mode the parent queues writer commits, with waiting counted in push time. `fleet.csv` repeats the total wall time for each row in a worker-count trial. Individual worker times overlap.
