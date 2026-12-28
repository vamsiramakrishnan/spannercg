# Real dependency upgrades with independent verification

Two measured CLI passes compare PR 99 (164ace73375b554463255b29a28c6ce5ff08d266) with the local stacked build (ea4d21d3a8e83cabe40eae1c67b996cc17b68214). The runs use Node 24.24.0, TypeScript 5.9.3, Python 3.12 and tiktoken 0.14.0. All code runs locally. The candidate checks share one installed-baseline compilation per unchanged checkout and package within a single process. They still compile every candidate against a clean baseline. A failed baseline is reported as unknown.

## What changed

| Measurement | PR 99 | Batch with grouped diagnostics |
| --- | ---: | ---: |
| Candidate and consumer comparisons | 16 | 16 |
| CLI invocations | 16 | 7 |
| Clean, regression, unknown | 5, 8, 3 | 5, 8, 3 |
| Printed diagnostic records after expansion | 108 | 108 |
| False clean verdicts | 0 | 0 |
| Actual stdout tokens | 11,762 | 6,906 |
| Minified output tokens | 8,320 | 6,906 |
| Minified tokens per repair, full 16-check sweep | 4,160 | 3,453 |
| Standalone minified tokens, four before and after reports only | 1,213 | 1,187 |
| Mean complete CLI wall time, seconds | 45.127 | 25.337 |
| Mean complete CLI CPU time, seconds | 85.725 | 47.214 |

The two CLI runs per arm use forward and reversed batch order. The CLI measurements include process start and exit, and exclude fixture generation, offline oracle compilation and probe time. See results.json for individual observations and independent check times. The verification workers ran on a shared host with other concurrent workloads, so timings are directional. As a separate control, process.cjs uses one process per arm and excludes test-plan rendering. The 16 API results match the corresponding CLI objects without the attached plan. Single-process CPU seconds were 64.886 and 49.987 for individual calls, versus 26.097 and 28.854 for batches. These help separate compiler reuse from process startup costs. Host contention differed between the runs.

Tokens are counted using o200k_base over full tool stdout and again after JSON minification. Full stdout falls 41.3%. The minified comparison shows 17.0% savings. Grouping adds two tokens on several small outputs. The work saved is concentrated in repeated compiler errors, especially the 28-error Minipass upgrade. The four direct repair reports save 2.1% in isolation. The denominator for amortized cost is the two confirmed repairs across the full 16-check workload, including controls. No model generated those edits. These results exclude model input, completion and cache charging, and cannot establish billed cost or real coding-agent task success.

## Independent checks

The suite uses public pinned releases of path-scurry, zod-to-json-schema and zod-validation-error. The manifest pins source archives, package digests, candidate versions and a subset of each consumer's lockfile dependencies needed for compilation. No install hooks or project test runners run. An unchanged Zod 3.23.3 package is included as a no-op. All projects are unindexed, so graph status is missing, proposed tests are empty and fullCI remains true. Test prioritization is outside this benchmark.

The reference compiler physically replaces the entire target dependency in disposable copies. It runs tsc --noEmit both before and after the swap. If the baseline fails, the expected report is unknown and shows the baseline diagnostics. Otherwise the expected report uses the candidate diagnostics. The scoring script checks every message, file, line, column, code and original order against this independent invocation. It also verifies equality of the entire expanded CLI report with the PR 99 report, including import lists, status, installed package version, reasons, test plan and fullCI. CLI exit codes are checked separately.

Two deterministic repairs are verified by the physical compiler and independent executable probes.

- path-scurry v1.6.3 with lru-cache 9.1.1 initially reports seven errors and fails when loading the default export. The named import fixes the new version. The edited consumer fails to compile against installed lru-cache 7.14.1, so both tools correctly report unknown against that old baseline. The new version passes tsc, cache set/get checks and a path-resolution probe.
- zod-to-json-schema at 819447de70076ad106a9a4b911adcb27c3e04ec0 with Zod 3.23.5 initially reports TS4104. An enum projection leaks a frozen source array into a mutable output field. Making a copy fixes the compiler error and permits output mutation while preserving the source array. Both tools return clean for the repaired consumer.

A clean compiler run and focused runtime probes do not establish general runtime compatibility. These are two known fixes across public releases, with no statistical claim beyond this sample.

## Recheck the saved evidence

Install tiktoken 0.14.0 with the o200k_base vocabulary available locally. Run the following from this directory with Python assertions enabled.

```bash
python3 score.py base1 grouped1 grouped2 base2
```

## Repeat the benchmark

Use built checkouts with TypeScript 5.9.3. In a clean copy of this directory, supply a directory of pinned archives. The keys of archive-map.json are the exact filenames. Its values are the public archive URLs. The harness verifies each source archive SHA-256 and commit, and each package SHA-512 against the consumer lockfile or manifest. To keep the evidence archive small, third-party sources are excluded. To prepare the archive directory separately on a machine with network access, download the public URLs using their mapped filenames. Run only in an isolated development environment. The probes execute public package code.

```bash
bash reproduce.sh /path/to/archives /path/to/pr99 /path/to/patched
```

The runner creates a fresh work directory and replaces its local results. The archived results include both CLI passes and all physical compiler diagnostics. The full run is offline once the archives, dependencies and tokenizer vocabulary are available.
