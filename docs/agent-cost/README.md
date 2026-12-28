# What does a verified change cost?

A location from the compiler is often enough to identify one definition. The first experiment asks how much it costs to return the evidence for that edit. The second asks how much compiler work can be shared when choosing an upgrade.

This is a replay kit for [#100](https://github.com/cloudspannerecosystem/spannercg/issues/100) and [#101](https://github.com/cloudspannerecosystem/spannercg/issues/101). It stays on the fork to keep generated data out of the product changes.

## What passed

| Workload | Original | Proposed | Independent check |
| --- | ---: | ---: | --- |
| Known names, four repositories | 474,167 tokens | 35,961 tokens | 79 → 96 complete indexed bodies out of 96 |
| 34 seeded repairs, dynamic tokens per fix | 5,477 | 1,273 | 34/34 in both, TypeScript plus exact file restoration |
| Same repairs with tool definitions charged per task | 6,708 | 2,654 | All fallback reads included |
| Three four-turn explorations, requests plus responses | 59,178 | 53,382 | All 12 reconstructed, seven retained blocks |
| 16 dependency comparisons, minified result tokens | 8,320 | 6,906 | 108 diagnostics reconstructed, zero false cleans |
| Same CLI sweep, mean wall time on a shared host | 45.13 s | 25.34 s | Forward and reverse passes |
| Two real dependency repairs, visible model input per fix | 2,339 | 1,232 | Both passed physical compiler and runtime probes |

Each row has a different denominator. Never multiply these ratios. Source and token counts use the actual TypeScript implementation and o200k_base. These are local SQLite experiments. No hosted Spanner latency or billed inference claim.

**The strongest controls matter.** The existing node tool with a file and line used 966 dynamic tokens per seeded fix, lower than the new path. With a cold schema charge, a direct 51-line read used 2,389 tokens. Focused exploration keeps test pointers, needs only the default tool, and resolved 33/34 cases in one response. The four upgrade reports surrounding the two fixes alone saved 2.1% against minified JSON. Larger gains came from the other high-error comparisons.

## Two real upgrades

Three independent one-shot coding contexts received the same repair instructions and separate evidence packets for path-scurry with lru-cache 9.1.1 and zod-to-json-schema with Zod 3.23.5. The collection script chose the tool and location. Each model could read only its assigned packet. It produced edits without access to the reference repair. The verifier required a failing compiler and a matching failure probe before editing, then a passing compiler and a working cache or mutable enum result after editing. All three returned the same two edits. This is one sample per configuration on two known tasks. The optimized control was added after the first pair.

| Packet | Evidence plus instruction | Visible answer | Verified | Illustrative USD per fix |
| --- | ---: | ---: | ---: | ---: |
| A · #99 CLI and default explore | 4,678 | 83 | 2/2 | 0.002505 |
| B · grouped CLI and explore at the diagnostic | 2,464 | 83 | 2/2 | 0.001398 |
| C · minified #99 CLI and node with file and line | 1,222 | 83 | 2/2 | 0.000777 |

The last column is sensitivity arithmetic at hypothetical $1 per million input and $4 per million output tokens. Replace those prices as needed. Divide the sum across all attempts, including failures, by the number of verified fixes. Count the packet and instruction once and the visible edit array once. The packet embeds the chosen tool arguments, responses and any extra source reads. This excludes agent orchestration, system instructions, schemas, hidden reasoning, cache effects, repeated histories, execution costs and invoice rounding. These runs do not expose provider usage records. They cannot establish a general accuracy guarantee or dollar savings. The controller also cannot choose a different tool. The separate deterministic benchmark includes fallbacks and schema sensitivity.

## Review and reproduction

| Change | Fork head |
| --- | --- |
| Focus a unique local name | [246edd7](https://github.com/vamsiramakrishnan/spannercg/commit/246edd7863cd7c288dcdcbbc178c2adee548cdf9) |
| Narrow at a diagnostic | [f0249f2](https://github.com/vamsiramakrishnan/spannercg/commit/f0249f2b4f34db9853e4f17e46e65199424ca5c1) |
| Address a complete rendered block | [b1991fd](https://github.com/vamsiramakrishnan/spannercg/commit/b1991fd907dd2137f4e638662fc0575a03351fcb) |
| Reuse retained evidence | [0ac40eb](https://github.com/vamsiramakrishnan/spannercg/commit/0ac40eb9001088c0e9cd47059868118a26ed5e07) |
| Share installed baselines | [dee74c7](https://github.com/vamsiramakrishnan/spannercg/commit/dee74c7ecc11bc2ce06a675dabb4a58c19cca226) |
| Group diagnostics | [ea4d21d](https://github.com/vamsiramakrishnan/spannercg/commit/ea4d21d3a8e83cabe40eae1c67b996cc17b68214) |

Use clean, isolated checkouts. Build with Node 24.24.0, npm ci and npm run build. Use TypeScript 5.9.3 and Python 3.12 with tiktoken 0.14.0. The benchmark executes public dependency code in the two runtime probes. Use an isolated environment. Keep the following absolute paths.

* UPSTREAM points to dist at 74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc.
* PATCHED points to dist at 0ac40eb above.
* PR99 points to the checkout at 164ace73375b554463255b29a28c6ce5ff08d266.
* CLI points to the checkout at ea4d21d above.
* CASES is a new directory for public repo checkouts.

[Seeded repair harness and all controls](repairs/README.md) includes the task manifest and file hashes. [Physical upgrade harness](upgrades/README.md) includes source archives by digest, lockfile checks, the compiler oracle and raw reports. These two experiments run independently.

After preparing the four repositories in the repairs guide, run the following from this directory. Use a new copy to avoid overwriting the recorded measurements.

```bash
export SPANNERCG_NO_STORE_WORKER=1 SPANNERCG_TELEMETRY=0 SPANNERCG_PARSE_WORKERS=1
cd context
while IFS=$'\t' read -r key repo rev; do
  git -C "$CASES/$key" checkout --detach "$rev"
  node index.cjs "$UPSTREAM" "$CASES/$key"
done < checkouts.tsv
node control.cjs "$UPSTREAM" "$CASES" raw.jsonl
node replay.cjs "$PATCHED" "$CASES" all.jsonl
python3 compare.py raw.jsonl all.jsonl
node eval.cjs "$UPSTREAM" "$PATCHED" "$CASES"
python3 score.py
```

The lookup sample chooses 24 unique names per repo by deterministic hash and checks the indexed range against disk. This cannot catch a bad index span. All 288 original control responses stayed byte-identical. The 12 follow-ups are hand-written. The client sends all earlier labels within each conversation. Reference expansion checks run outside the measured path to prove reconstruction. An agent that evicts context must fetch the evidence again. The 12-turn cost includes requests and labels and excludes session initialization.

After creating the work directory in the upgrade harness, regenerate the model packets and verify the saved answers. The first command reads the two unmodified upstream consumer sources. It does not read the fixes. The second replays the recorded edits on fresh copies with physical dependency swaps. For a new model trial, use a separate context for each packet and substitute its letter in paired/prompt.txt. Save each unmodified JSON answer under the corresponding letter. No model API is needed for replay.

```bash
cd paired
node collect.cjs "$PR99/dist" "$PATCHED" ../upgrades/work "$CLI/dist"
python3 check.py ../upgrades/work "$PR99" ../upgrades/probes.cjs
```
