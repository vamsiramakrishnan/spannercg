# Local replay for [SpannerCG #110](https://github.com/cloudspannerecosystem/spannercg/pull/110)

These files live on a separate fork branch so the six implementation diffs stay focused. The [JSONL samples](samples) include warmups where applicable. Recompute the table from this directory with Python 3 and no cloud credentials.

```sh
sha256sum -c SHA256SUMS
python3 report.py
```

## Measurements in milliseconds

```text
operation                     n      p50      p95      p99      max
reads base                  268    138.4   1163.1   2703.1   3285.2
reads candidate             268    133.9    274.4    370.8    459.8
symbols base                100    213.1    346.7    423.3    441.9
first ranked base            20      2.6      5.3      5.7      5.7
symbols candidate           100     76.6    147.4    166.6    230.5
first ranked candidate       20    210.3    344.8    361.4    361.4
manifest base               150    760.3   1049.0   1252.5   1395.5
graphMs base                150     38.0     80.7    120.4    152.4
registryMs base             150     20.1     37.7     75.0     92.8
manifest candidate          150    661.1    944.2   1238.7   1276.1
graphMs candidate           150      7.3     11.7     22.9    133.4
registryMs candidate        150     16.4     28.1     41.2     65.3
pooled                      200     52.1     81.4     92.1     96.3
status                      500     43.1    201.4    355.0    546.1
consumers                   400    238.5    506.7    747.9    787.2
Whole-push p99 ratio, exploratory paired bootstrap, 95%: 0.86 1.44
```

## Reading the numbers

The Spanner Emulator ran on loopback with the real Node client, Node 24.24 and @google-cloud/spanner 8.10. Every test used one sequential stream per workload. Other workloads and builds overlapped on this host. Percentiles use nearest rank, excluding negative warmup IDs only. The third slowest observation determines p99 in 268 samples. Treat the counts and parity assertions as the regression tests. These single-host timings cannot establish a managed Spanner SLO.

- **Reads** compare upstream main with the first change through `ToolHandler.execute`. A 50,000-entry catalog points one repository at [Hono e04b4f2](https://github.com/honojs/hono/tree/e04b4f2fd72bf9f91b124ad6d422bc7eee39a074), with 268 indexed files, 3,922 nodes and 20,120 edges. Three warmups precede each mode. Compare five cold pairs, then visit every path once with router reuse and the normal freshness interval. Check each complete response against the control and each five-line window against the checkout. The table uses the 268 warm pairs. MCP transport, indexing and process startup are outside the timer.
- **Symbols** compare the first and second changes on the same Hono graph. Each of 100 distinct names starts with a fresh store. Every fifth pair also compares the first ranked query and reissues the exact query after building the index. A session that does both pays the deferred cost. This timer excludes catalog routing.
- **Status** walks 500 primary-key pages through JSON serialization. One row uses a real job transition and conditional commit. The rest use generated summaries. Check all 50,000 IDs, counts and revisions. The default unpaged collector has no comparable page latency.
- **Pooled reads** store 50,000 one-file graphs with identical paths and node IDs, unique bodies and four populated tables. Compare full MCP dispatcher results with independently generated expectations for 200 distinct repositories after five warmups. No dedicated-storage baseline exists for this layout.
- **Consumers** use 50,003 seeded rows, including cursor ties and a mismatched normalized symbol. Fifty scopes of 800 allowed repositories each return exactly 40,000 expected results over 400 pages, including literal version evidence. This measures page retrieval, without a baseline. The caller supplies authorization. Concurrent updates can change results across pages.
- **Manifest** compares main with the full stack on two generated 2,000-file targets in a 50,000-entry catalog. Alternate order for 150 paired single-file edits after three warmups. Time a claimed push through publication, excluding extraction. Assert one vs 2,000 returned rows on both inventory reads and check all final graph files and registry receipts. These are returned rows, not a query-plan scan count. The earlier [prototype trials](https://github.com/vamsiramakrishnan/spannercg/blob/f7d7a93babd2719a3427d8dfbde7ef6e16230662/docs/design/bounded-repository-reads.md#other-operations) disagreed on whole-push tail latency. An initial run of this port was stopped by the ancestry guard when the local checkout changed. The complete rerun used a fixed checkout.
- **Recovery** exercises edits, renames, deletions, changed SCIP evidence, a registry interruption, a missing trigger, a foreign checkpoint and a stolen writer fence in both layouts. These are correctness checks only.

## Repeat with fresh databases

Use a disposable directory, Linux x86-64, Git, Bash, Node 24 and the standalone emulator from the [Google Cloud CLI component archive](https://dl.google.com/dl/cloudsdk/channels/rapid/components/google-cloud-sdk-cloud-spanner-emulator-linux-x86_64-20261223164614.tar.gz). The archive used here had SHA-256 `55084bdafec6d762a1d4e93b0d91f8dcc4fa37e3ef1e6bd1d8a95e8f646dda0d`. Set `EMULATOR_DIR` to the absolute directory containing the extracted `emulator_main` and `HONO_REPO` to an absolute local Git checkout containing the pinned Hono commit. Keep port 9010 free. No hosted instance is needed.

From a clone of the fork with the branches fetched, set `FORK` to the clone's absolute path. In a new empty working directory run the following.

```bash
set -eu
git -C "$FORK" archive origin/bench/scale-50k docs/scale-replay | tar -x
mv docs/scale-replay replay
checkout() {
  git -C "$FORK" worktree add --detach "$PWD/$1" "$2"
  (cd "$1" && npm ci && npm run build)
}
checkout main 74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc
checkout reads bf63249cbfe1249521a8f333cf4e386655c26723
checkout search 368b9c30085ae77662aee8b7cfc1ddbd6c06b9ae
checkout status f5d8d51a932a4b4afb7086d3216e8311d65176f6
checkout pooled f1a91025f76171cf6bdbbb9b484a7f1c23ded3d1
checkout consumers f5b37989df136b8204a816af1d062f57d10c0de3
checkout stack cb7fed9094e2844ed94697e3121c8e2f3e833a64
cd replay
ln -s ../stack/node_modules node_modules
for workload in reads symbols status pooled consumers manifest recovery pooled-recovery
do
  bash replay.sh "$workload"
done
python3 report.py .
```

The collected samples used isolated worktrees for the individual changes, followed by a combined tree for pooled reads and pushes. The pinned replay uses the cumulative review branches. The dashboard selection fix landed after the pool measurement and does not participate in the timed dispatcher. The replay scripts normalize directory names and use a fresh emulator per workload. Raw observations are in `samples/`. Reruns write to the current directory.
