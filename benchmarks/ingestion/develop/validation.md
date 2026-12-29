# Validation of the integration branch

The [tested commit](https://github.com/vamsiramakrishnan/spannercg/commit/5af31851592f0dabc0a2e6890c31491ec1f4e12e) has tree `84bb94f308ef6fa0db3785efb09183e760e3fb65`. The remaining commits add documentation and evidence. These checks ran on Linux x86-64 with Node 24.24.0 and npm 11.21.3. They did not use a hosted database.

| Check | Outcome |
| --- | --- |
| Locked installation and TypeScript build | `npm ci` and `npm run build` succeeded. |
| Socket-independent test run | 3,494 distinct passes and 313 skips across two runs. Coverage thresholds passed on the three configured modules. |
| Emulator and focused regressions | 418 passed across 43 files. One SCIP sync test requires Omni and skipped. |
| Unix socket suites | 11 tests failed across three files. The host denied AF_UNIX listen with `EPERM` in both the home and temporary directories. These tests need another host. |
| Omni | Docker and Omni were unavailable. The Spanner Emulator does not qualify the Omni backend. |
| Performance | [Two paired trials](README.md) with explicit performance gates and raw samples. |

The emulator and unit sets overlap. Do not sum their pass counts. The three-worker run reported 2,888 passes and 313 skips, then exited nonzero because the extraction worker had exited unexpectedly. A single-worker rerun passed all 606 extraction tests plus 72 already counted tests on connection profiles, Spanner clients and Omni setup. The initial broad run exposed a search cache mock that lacked the merged reader API. The corrected mock now exercises the native table read and keeps the cache authorization checks. A transient health probe assertion under parallel load passed on isolated and emulator reruns.

## Reproduce

Run at the tested SHA with the lockfile and built CLI. On a host with Unix sockets, omit the three exclusions to run the full suite.

```bash
npm ci
npm run build
SPANNERCG_TELEMETRY=0 node_modules/.bin/vitest run --coverage --maxWorkers=3 --minWorkers=1 --testTimeout=60000 \
  --exclude __tests__/cli-daemon-explore.test.ts --exclude __tests__/mcp-daemon.test.ts --exclude __tests__/proxy-connect.test.ts
# Repeat extraction in one worker with the three coverage targets.
SPANNERCG_TELEMETRY=0 node_modules/.bin/vitest run --coverage --maxWorkers=1 --minWorkers=1 --testTimeout=60000 \
  __tests__/{extraction,spanner-client,connection-profile,omni-setup}.test.ts
```

For the emulator, use the temporary work directory prepared by [run.sh](run.sh) through emulator extraction. Apply this command there before either timed replay. It uses the pinned `replay/tests.sh` startup and teardown with a wider test selection and two workers.

```bash
sed 's/{terraform-template,/{search-cache,pinned-publication,stateless-delta,registry-ledger,catalog-routing,terraform-template,/;s/maxWorkers=3/maxWorkers=2/' \
  replay/tests.sh > replay/integration-tests.sh
bash replay/integration-tests.sh
```

## Regression coverage

- An interrupted pooled publication exposes the old SHA, source and symbols through a pinned reader. After retry, the same reader still sees the old revision while a new attach sees the repaired one.
- A denied cleanup read preserves the file marker. Unsupported or missing indexes fall back to scoped SQL. An oversized aggregate cannot retain the previous generation's value if a fenced write fails.
- A three-file test uses SQLite and a mocked remote to keep unrelated target nodes, edges and retry rows during stateless rebind. Deleted targets and consumed retries stay absent.
- An isolated catalog migration on the emulator exercised the old schema without `sites`, then added the column and replayed identical SCIP input. One repair restored both caller versions. The next replay skipped the file. A subsequent single-caller update removed the detailed payload.
