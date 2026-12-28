# Independent checks against released packages

Run from a built SpannerCG checkout with TypeScript 5.9.3. The reference run used Node 24.24.0.
The replay needs Python 3.10+ and access to GitHub archives and npm. It verifies the archive
checksums, copies the locked compiler inputs into temporary directories and runs the installed
compiler. It does not install packages globally or invoke repository scripts.

```sh
python3 /path/to/replay-consumers.py --package zod --version 3.23.5 --cli
python3 /path/to/replay-consumers.py --cli
```

Omit `--cli` to run only the independent compiler checks. The JSON records observations
from standalone `tsc --noEmit` after replacing the installed package in a disposable copy.
The `expected` field gives the corresponding prediction for SpannerCG. A null prediction
means a repair applied after the upgrade, which is a compiler-only control.
The original lock remains in place to describe the baseline. All candidate checks
simulate deliberate upgrades. Error counts include cascading diagnostics.

| Consumer | Locked version | Candidate | TypeScript errors before → after |
|---|---|---|---|
| path-scurry 1.6.3 | lru-cache 7.14.1 | 7.18.3 / 9.1.1 | 0 → 0 / 7 |
| path-scurry 1.7.0 | lru-cache 9.0.0 | 9.1.1 | 0 → 0 |
| path-scurry 1.6.3 | minipass 4.0.2 | 5.0.0 | 0 → 28 |
| zod-to-json-schema 819447de | zod 3.23.3 | 3.23.4 / 3.23.5 | 0 → 0 / 1 |
| zod-to-json-schema 819447de | zod 3.23.3 | 3.24.4 / 4.0.0 | 0 → 2 / 55 |
| zod-validation-error 3.4.0 | zod 3.23.8 | 3.24.4 / 4.0.0 | 3 → 3 / 27 |

[Zod 3.23.5](https://github.com/colinhacks/zod/blob/541a862e978f96eb391849a6bf16be84231aa1b3/src/types.ts#L4142)
made EnumValues readonly. The [consumer](https://github.com/StefanTerdell/zod-to-json-schema/blob/819447de70076ad106a9a4b911adcb27c3e04ec0/src/parsers/enum.ts#L11)
returned the array as a mutable string array, producing TS4104. The single-line
[upstream repair](https://github.com/StefanTerdell/zod-to-json-schema/blob/1d6555ca365960f1a291f8fe36807fae71906c80/src/parsers/enum.ts#L11)
restored a clean check in isolation. In path-scurry 1.6.3, switching to a named LRUCache
import removed all seven errors with 9.1.1. The last consumer has three pre-existing
Node declaration errors on this compiler, so the overlay should return unknown.
These are type-checks only. No runtime tests, cloud services or CI savings were measured.
