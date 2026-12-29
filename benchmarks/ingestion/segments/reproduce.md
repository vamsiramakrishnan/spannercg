# Reproduce the immutable graph experiment

The two order-swapped runs use the measured parent `589d156bde8dc73656698eee156d63e1238d30fa`. A third replay and the tests use the PR head `7783face3411a17d3f83f5be607a33d8dcade6ea`, which adds a preflight budget for Git bodies and cleanup checks for retained segments.

Use a fresh Linux x86-64 workspace, Node 24 (measured with 24.24.0), Git, Python 3.12.16 and the loopback Cloud Spanner emulator. The scripts use the Git objects at the pinned revisions. They never run application code from those histories. The graph code and dependencies must come from trusted checkouts. No cloud credentials or hosted database are required.

## Verify the saved observations

The emitted JavaScript fingerprints for the two balanced runs are in [build.sha256](results/build.sha256). See [tip-build.sha256](tip-build.sha256) for the hardened build. Paths are relative to the replay workspace. Tests used the final sources. The Omni-only SCIP sync test was skipped. The drop-retry test simulates resurrected storage and the shared purge test runs against the emulator.

For byte-for-byte checks use the measured Python version. Other versions can round floating point sums differently. From this directory, run `bash replay/verify.sh`. It recomputes all three sets of checks, the disjoint phase timings and the combined results. It compares each result file byte for byte. An expected strict performance gate exit of 1 records a failed target even if all correctness assertions pass.

## Replay both orders and verify the final commit

Run the following from the root of this evidence checkout in the fork. The final directory structure has sibling `scg`, `frozen`, `emu`, `replay`, `corpus` and `objlogs` directories. All dependencies use the same lockfile. Both arms run with stable identities, file position maps, extraction caching, incremental resolution and source storage enabled. Only the candidate selects the segment format.

```bash
set -euo pipefail
git fetch origin refs/heads/perf/immutable-graph
work=$(mktemp -d)
git worktree add --detach "$work/scg" 589d156bde8dc73656698eee156d63e1238d30fa
git worktree add --detach "$work/frozen" 8771a8625547b572ea481b484a3ab90c4f22ff1c
mkdir "$work"/{corpus,emu,objlogs}
cp -r benchmarks/ingestion/segments/replay "$work/"
cd "$work"
(cd scg && npm ci && npm run build)
ln -s ../scg/node_modules frozen/node_modules
ln -s ../scg/node_modules replay/node_modules
(cd frozen && npm run build)
node replay/fetch.cjs
node replay/fetch.cjs --check
curl -fSL https://dl.google.com/dl/cloudsdk/channels/rapid/components/google-cloud-sdk-cloud-spanner-emulator-linux-x86_64-20261223164614.tar.gz -o emu.tar.gz
echo '55084bdafec6d762a1d4e93b0d91f8dcc4fa37e3ef1e6bd1d8a95e8f646dda0d  emu.tar.gz' | sha256sum -c -
tar -xzf emu.tar.gz -C emu

bash replay/experiment.sh extended >objlogs/extended.log 2>&1
bash replay/experiment.sh replay >objlogs/final.log 2>&1
bash replay/compile-proof.sh
bash replay/recalc.sh --proof
mv objlogs results
mkdir objlogs
REVERSE=1 bash replay/experiment.sh replay >objlogs/final.log 2>&1
bash replay/recalc.sh
mv objlogs reversed
python3 replay/combine.py results reversed >combined.json
(cd scg && git switch --detach 7783face3411a17d3f83f5be607a33d8dcade6ea && npm run build)
mkdir objlogs
bash replay/tests.sh >objlogs/tested.log 2>&1
bash replay/experiment.sh replay >objlogs/final.log 2>&1
bash replay/recalc.sh
mv objlogs confirmation
python3 replay/warm.py >warm.json
bash replay/verify.sh
```

The recorded full replays used independent, preseeded loopback emulators. The controls and candidates ran serially, alternating within each pair. Reversal swaps the repository slots and which writer runs first. The seven-file TypeScript supplement ran alongside other checks and validates coverage only. Its build predates explicit rollback on the two integrity failures. All three timed replays include that fix.

## Accounting

- The ingestion timer starts before constructing the Git-backed writer or running sync. It stops after the registry commit and local checkpoint. The compiler, SQLite, metadata, bodies, object integrity checks, receipt reads and publication are included. Initial corpus setup, emulator provisioning, seed data, schema changes and validation are separate.
- The first-query timer opens a new reader on each revision and retrieves incoming edges for the most referenced node. The candidate pays for the complete download and SQLite hydration. The control opens the direct Spanner store. Read measurements include calls made during open. The first exact lookup runs on each final reader before the warm loop. The same reader then runs 20 queries of each kind. Counts and ordered payload digests must match. The fresh and warm probes use different nodes. Warm probes reuse a deterministic declaration per window. Search results omit volatile update timestamps. Edge checks include both endpoints, kind, line, column, provenance and metadata.
- Publication byte estimates use the project’s mutation builder estimator for BatchWrite groups and committed transaction mutations. They include all new encoded objects and manifests. Segment metadata is inside the counted manifest. The all-in estimate adds registry writes and separate graph metadata from the control. The estimator uses field sizes and a fixed allowance per mutation builder call. These are logical client-side write estimates. They omit protocol framing, retries, backend indexes, disk amplification, bytes read and billing.
- The validator queries both physical stores independently of the writer. It checks the segment reader against the writer and a clean checkout. It hashes every retained object, checks the registry head and terminal job, verifies no row projection exists in segment slots, checks all neighboring sentinels and compares six normalized groups against a clean checkout. `report.py` also checks raw payload equality across writers. `combine.py` verifies identical outputs after swapping slots.
- The compiler audit uses a separate TypeScript program on a physical checkout. It checks that the published representations match the locally rebuilt inputs to the audit. A missing edge stays a miss even if both writers agree.
