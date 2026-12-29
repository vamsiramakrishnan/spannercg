# Replaying one-file Hono pushes on the Spanner Emulator

[Upstream baseline](https://github.com/cloudspannerecosystem/spannercg/commit/74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc) · [Candidate change](https://github.com/vamsiramakrishnan/spannercg/commit/b772a64036fbe1b26757901ded116849247eda4f) · [Hono input](https://github.com/honojs/hono/tree/e04b4f2fd72bf9f91b124ad6d422bc7eee39a074) · [Raw pairs](hono-push.jsonl) · [Verification log](hono-push.log)

## Results

The candidate took less time in all 120 timed pairs. Each pair used identical new content in both checkouts. The run used separate databases on the same local emulator and alternated which version ran first.

| Incremental push | main | Candidate | Ratio | Exploratory 95% interval for ratio |
| --- | ---: | ---: | ---: | ---: |
| p50 | 1,737.08 ms | 384.07 ms | 4.52× | 4.37–4.77× |
| p95 | 2,130.49 ms | 542.65 ms | 3.93× | 3.63–4.22× |
| p99 | 2,402.09 ms | 779.54 ms | 3.08× | 2.73–4.20× |
| Maximum | 2,450.82 ms | 798.32 ms |  |  |

The initial full load took 12.67 s on main and 14.31 s on the candidate. That single observation per version, always main first, cannot establish a full-load trend. The table covers subsequent one-file pushes only.

Recompute the table from this directory using Python 3 with assertions enabled.

```sh
sha256sum -c SHA256SUMS
python3 analyze.py
```

## What the timer covers

1. Create 50,000 synthetic catalog entries. Populate two dedicated graph databases from the same Hono snapshot, one per version. The other 49,998 entries have no graph data. Use one sequential writer at a time.
2. Index Hono's `src` and `package.json` once with the baseline. Copy the SQLite index and checkout. For each edit, revise the JSDoc for `parseFormData` in `src/utils/body.ts`, along with its local docstring, size and content hash. Git HEAD stays fixed.
3. Time `CodeGraph.pushToSpanner({storeSource: true})` through publication, including graph cleanup, source writes, edge repair and registry updates. Exclude file editing, extraction, setup and verification. Both versions read all 268 graph markers and 268 registry receipts on every edit. Neither uses the inventory optimization proposed in [#116](https://github.com/cloudspannerecosystem/spannercg/pull/116).
4. Exclude three warmup pairs (negative IDs). Use nearest-rank percentiles. With 120 pairs, the second slowest observation determines p99. The exploratory intervals use 10,000 paired circular block bootstrap resamples with blocks of five consecutive pairs and seed 116. They describe variation within this one shared-host run. Managed Spanner latency, rows scanned, costs, other graph sizes and concurrent writers remain unmeasured.

## Correctness checks

Each edit must push one file to both stores, leave 267 unchanged and restore 57 incoming edges. At the end of each run the script checks all 268 source bodies, file markers and registry fingerprints, the published heads and writer epochs, 124 completed jobs in order and the absence of an active job. It compares sorted rows for 3,922 nodes, 20,120 edges and 34,492 unresolved references against SQLite. It normalizes boolean values and applies the baseline writer's existing 2,000-byte clamp to one oversized reference name. The final marker sets and graph digests must match between versions.

## Repeat on loopback

The run used Linux x86-64, Node 24.24.0, `@google-cloud/spanner` 8.10.0, Git, Bash and Python 3. Use an empty directory and free port 9063. The scripts require the local emulator address and use an ephemeral instance with no hosted credentials. The [emulator archive](https://dl.google.com/dl/cloudsdk/channels/rapid/components/google-cloud-sdk-cloud-spanner-emulator-linux-x86_64-20261223164614.tar.gz) used here has SHA-256 `55084bdafec6d762a1d4e93b0d91f8dcc4fa37e3ef1e6bd1d8a95e8f646dda0d`. Extract it in the working directory. The `emulator_main` binary has SHA-256 `35f6068a20bac22f26ea116d7afc866b9d96b668ed7261c9914285be452d95b9`.

```bash
set -euo pipefail
export EMULATOR_DIR="$PWD/bin/cloud_spanner_emulator"
export HONO_REPO="$PWD/hono"
export SPANNERCG_TELEMETRY=0
git clone --no-checkout https://github.com/honojs/hono.git "$HONO_REPO"
git clone --no-checkout https://github.com/vamsiramakrishnan/spannercg.git fork
git -C fork archive origin/bench/push-prefix-50k docs/push-replay | tar -x
mv docs/push-replay replay
build_version() {
  git -C fork worktree add --detach "$PWD/$1" "$2"
  (cd "$1" && npm ci && npm run build)
}
build_version design-base 74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc
build_version push-pr b772a64036fbe1b26757901ded116849247eda4f
ln -s ../push-pr/node_modules replay/node_modules
cd replay
sha256sum -c SHA256SUMS
bash with-emulator.sh bash -ec 'node seed.cjs && PUSH_OUTPUT=rerun.jsonl bash hono-push.sh 120'
python3 analyze.py rerun.jsonl
```

The script exits on any mismatch. Check for `PASS paired pushes 120` before interpreting latencies. The scripts and samples live on a separate fork branch to keep the upstream code review small.
