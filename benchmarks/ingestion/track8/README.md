# Track 8 · Keeping call facts and graph blocks reusable

[Report and limitations](RESULTS.md) · [Compiler design](../../../docs/function-reuse.md) · [Storage design](../../../docs/graph-blocks.md)

The question is how much work remains between finding a cached compiler answer and serving the first graph query. All switches below default to off. Use the [Track 7 setup](../track7/README.md#function-and-fragment-replay) including the pinned Git histories and local Spanner emulator. Use new disposable scopes. No remote database is needed.

## Writer

- Use `SPANNERCG_FUNCTIONS=1` with explicit TypeScript resolution and sealed Git inputs. The parent and tip must use the same settings. The resolver fingerprints the graph declarations it consulted, including imported targets and missing entries. It compares the current graph after extraction. An input or mapping mismatch returns to normal resolution.
- `SPANNERCG_PERSIST_FUNCTIONS=1` keeps up to nine compressed entries, each limited to 8 MiB before and after compression. Entries include pre-resolution facts and TypeScript outcomes, including misses. On restart, check the pinned parent revision, compiler version, options, path selection, declaration inputs, ordered program contents, signatures and current graph identities. Old formats, missing entries and corrupt bytes fall back. Treat the local SQLite writer as trusted. A revision with no affected files can leave the following restart without a checkpoint for that exact SHA.
- `SPANNERCG_DIRECT_CALLS=1` passes extracted calls directly to resolution for eligible call-only edits. The writer updates coordinates on existing declarations and leaves incoming edges alone. After resolution it compares the ordered failed-call tuples outside the edit with SQLite, translating the line shift. On equality, keep those rows and replace only the edited range. Otherwise rewrite all failed calls for that owner. The Git revision remains pending until the update completes. This still scans the failed-call list and shifts affected line numbers. It does not eliminate complete file parsing by TypeScript.
- `SPANNERCG_PARALLEL=1` allows independent Git extraction through the existing worker pool, bounded by `SPANNERCG_PARSE_WORKERS`. Graph mutations stay in file order. `SPANNERCG_PARALLEL_ENCODE=1` dispatches compression of blocks of at least 32 KiB in batches of up to four and assigns digests in original order.

## Storage and queries

- `SPANNERCG_FRAGMENTS=1` selects the v2 format. Set `SPANNERCG_BLOCK_KIB` to 64, 256 or 1024 for larger raw blocks. Each table and source has its own rolling boundaries. A minimum quarter-target interval and a forced cut after two targets control the size distribution. The final residual can include an additional short tail. Compressed sizes vary. Small files still pay for separate tables.
- `SPANNERCG_COLUMNS=1` selects v3. Nonempty edge and edge-location tables store a dictionary and contiguous integer columns. Direct readers keep occurrence links and produce only requested edges. Full materialization decodes ordinary tuples. The reader also understands v1 and v2. Old readers reject newer manifests. A scope preserves the highest manifest version it has used. For rollback, retain the previous scope.
- `SPANNERCG_BLOCK_CACHE=1` reuses decoded projections under the same configuration object identities, connection profiles, databases, repository and content keys. Every fresh session authorizes its own reads and checks payloads. The eviction limit is 128 owners or 8 MiB charged by raw file lengths. This is a limit on accounted input, not total V8 heap usage.
- `SPANNERCG_STORED_DIGEST=1` requires a **fresh experimental database created with that setting**. Spanner computes a stored payload digest on mutation. The transaction compares every required key against its computed digest and still rejects corrupt and missing inherited data. This moves hashing to the write path. The key inventory check remains linear in active keys. A preexisting database without that generated column fails closed. Do not substitute an application-maintained column. No migration is included.

## Check the recorded replay offline

From the repository root, run `python3 benchmarks/ingestion/track8/analyze.py` with Python 3.10 or newer. This reads [27 updates](evidence/final/updates.jsonl), [the catalog](evidence/final/after.json), [neighbor digests](evidence/final/neighbors.json) and [the verification log excerpt](evidence/final/checks.txt). The subset keeps the individual query timings, six parent and tip graph digests and counters used by the analyzer. It omits source contents, call records and parent timings. The script checks all three rotations against the [clean-build oracle](../track7/oracle.json) and counts 22,344 logged adjacency comparisons. The live replay below repeats those comparisons.

Under `final.all`, `first` is the median of three round totals in ms. Each round times three separate parent-to-tip updates through their first answers. `cold` includes the snapshot open and first lookup. `warm` contains 900 repeated lookups per arm in ms. Cold p95 equals the slowest of nine openings for each arm.

| Arm | First, ms | Cold p95, ms | Warm p95, µs |
| --- | ---: | ---: | ---: |
| `rows` | 8,323.9 | 58.56 | 28,812.80 |
| `v1` | 6,445.2 | 60.61 | 27.94 |
| `direct+256+digest+cache` | 3,727.4 | 384.43 | 94.73 |

Only the TypeScript commit improved against v1. Both Hono updates slowed down. The combined result includes the 344.6 ms and 384.4 ms openings and fails the latency gate. The experiments used a shared host and the local emulator.

## Replay

With Node 24, Git, Bash, Python 3.10+ and Linux x86-64, build the prototype and a separate control checkout. Start with a clean environment. Set `EMULATOR_DIR` to the absolute path containing `emulator_main` from the [pinned download](../develop/run.sh). Set `CORPUS` to the directory containing all five repositories or let the fetcher build it. Run from the candidate repository root.

```bash
set -eu
npm ci
npm run build
scratch=$(mktemp -d)
if [ -z "${CORPUS:-}" ]; then
  cp -r benchmarks/ingestion/segments/replay "$scratch/replay"
  node "$scratch/replay/fetch.cjs"
  export CORPUS="$scratch/corpus"
fi
export TRACK7_DEVELOP="$scratch/develop" RESULTS="$scratch/measurements"
base=2892608b15fededdd4e2e1875c900a64c134c6f8
git cat-file -e "$base^{commit}" || git fetch --no-tags https://github.com/vamsiramakrishnan/spannercg.git "$base"
git worktree add --detach "$TRACK7_DEVELOP" "$base"
ln -s "$PWD/node_modules" "$TRACK7_DEVELOP/node_modules"
(cd "$TRACK7_DEVELOP" && npm run build)
SPANNERCG_STORED_DIGEST=1 SPANNERCG_BLOCK_KIB=256 SPANNERCG_PARALLEL_ENCODE=1 SPANNERCG_FUNCTIONS=1 SPANNERCG_TS_REUSE=1 bash benchmarks/ingestion/track7/tests.sh
bash benchmarks/ingestion/track8/run.sh
```

The recipe runs all variants on the checked-out candidate and writes `$RESULTS/summary.json`. The recorded subset covers only the final three rotations. The fixture has 50,000 populated scopes when updates start. A run uses nine or 27 real parent snapshots and single-file fixtures for the remaining scopes. The original three commits are selected graph windows from two repositories. The additional cases exercise Zod, Guava and Kubernetes without enabling TypeScript compilation. Kubernetes has 77 nonempty probes, five nodes without callers and 18 intentionally absent IDs. All use 100 distinct incoming-edge probes.

Compare end-to-end times within one experiment. Individual feature screens have one observation per commit. Several controls share a schema so the generated-column write cost applies to all arms in that database. The final replay opens a new reader with an empty projection cache, then separately measures a second session with the same credentials. The last sweep, pinned-reader checks, database audit and complete adjacency comparisons happen outside the headline clock.
