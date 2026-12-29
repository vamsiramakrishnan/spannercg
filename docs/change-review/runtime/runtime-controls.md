# When the tests pass and the consumer no longer compiles

At [zod-to-json-schema 819447de](https://github.com/StefanTerdell/zod-to-json-schema/tree/819447de70076ad106a9a4b911adcb27c3e04ec0),
Zod 3.23.5 caused TS4104 at `src/parsers/enum.ts:11`. The type changed to a
readonly tuple. The [consumer](https://github.com/StefanTerdell/zod-to-json-schema/blob/819447de70076ad106a9a4b911adcb27c3e04ec0/src/parsers/enum.ts#L11)
returned it as a mutable array. Returning `Array.from(def.values)` fixed the
compiler error. All 187 runtime tests passed in all three configurations.

| Consumer inputs | TypeScript errors | allParsers, 3 tests | Full suite, 187 tests |
|---|---:|---:|---:|
| Zod 3.23.3 from the lock | 0 | 114.80 ms | 406.27 ms |
| Zod 3.23.5 | 1 | 114.11 ms | 344.61 ms |
| Zod 3.23.5 with the one-line fix | 0 | 90.72 ms | 320.73 ms |

Timings are wall-clock medians of three serial runs with rotating configuration
order. Each run includes Node startup and excludes staging, transpilation,
type-checking and coverage. Raw samples vary on the shared host. The full suite
ran in every configuration. No CI time was saved by the experiment.

An independent V8 coverage pass started each of the 31 original test files
separately on the locked version. Three called `parseEnumDef`. The first file
in the upstream index, `allParsers.test.ts`, called it three times. The other
two, `openApiMode.test.ts` and `parseDef.test.ts`, each called it once.
Coverage can help order tests. Exercising the function still did not catch the
type mismatch. Removing the other tests would need separate validation.

## Reproduce

Run on Linux x64 with libseccomp, Python 3.10+, Node 24.24.0 and esbuild 0.21.5.
From the checkout with esbuild installed, run the command below. Keep the two
scripts together. See the separate compiler controls for TS4104.

```sh
python3 /path/to/replay-runtime.py > runtime-results.json
```

The replay fetches checksum-pinned GitHub and npm archives. The recorded run
reused the same verified archives after unpacking. All ten runtime packages
in the baseline match the consumer's npm lock. There are no package install
hooks. esbuild transpiles the checked-in TypeScript test files as CommonJS
without type-checking. This exercises the original test index and assertions
without the upstream c8 and tsx wrappers. Each Node test process uses a minimal
environment, read permission only for its inputs, and seccomp socket denial.
The coverage pass uses an in-process V8 inspector session without a listener.
