# Paired TypeScript repairs on Hono, Ky, Hono Middleware and Zod

This is an offline deterministic repair trial. It tests a narrow workflow for a known symbol and diagnostic. It does not measure a paid coding model, general bug-fixing ability or a cloud bill.

## Results

All six arms restored all 34 target files. Each entry below divides the full arm cost by 34 verified repairs. A fresh schema per task favors the direct read, which carries no graph schema. With schemas already available, the existing node tool with path and line hints requires the fewest dynamic tokens. Location-aware exploration used 76.8% fewer dynamic tokens than default exploration and needed a follow-up on one of the 34 tasks. These controls establish a workload-specific result. Aggregate assertions about equal accuracy would require representative live trials with a prespecified error margin.

| Arm | One lookup sufficed | Follow-up reads | Result tokens per fix | Dynamic per fix | Cold per fix |
| --- | ---: | ---: | ---: | ---: | ---: |
| Explore by name | 27 | 9 | 5,345 | 5,477 | 6,708 |
| Node by name | 31 | 6 | 1,011 | 1,145 | 3,190 |
| Node with file and line | 32 | 4 | 818 | 966 | 3,011 |
| Focus by name | 33 | 2 | 1,773 | 1,904 | 3,285 |
| Explore at file and line | 33 | 2 | 1,133 | 1,273 | 2,654 |
| Direct 51-line window | 25 | 9 | 2,249 | 2,389 | 2,389 |

## Sampling

The frozen task file has SHA-256 `ad31468161b9048c4aa43ebf2dc55a55b4c684e3aacd5e5f2986495478c0a606`. The 34 challenges use different files. They exclude each repository's 24 names from the previous exact lookup trial. `select.cjs` runs the TypeScript checker without loading SpannerCG. In production source files with no syntactic or semantic diagnostics under the declared compiler options, it finds references bound to function parameters, then deterministically substitutes characters. It orders candidates by SHA-256 and takes at most ten distinct files and function names per project. Ambiguous or unindexed names remain eligible. These are seeded defects in real source, not historical fixes authored by maintainers. The location-aware variants were added after seeing the first name-only and direct-read controls. They use the same frozen set, so the variant comparison is exploratory.

## Execution

The harness unpacks each Git revision to a temporary directory, checks the original target files, plants one mutation per file, proves each triggers TS2304 or TS2552 at the corrupted location, and indexes the corrupted checkout. Each strategy receives the same diagnostic, path, symbol, line and column. A single deterministic solver parses the returned numbered source and chooses the nearest unambiguous parameter name by edit distance. The solver has no access to the unmodified source, task hashes, compiler checker or original spellings. The caller may use one 51-line read centered on the diagnostic and then a full-file read when evidence is insufficient. The direct read arm starts with the 51-line read. A wrong proposed edit is a failure. There are no silent retries.

A batch of proposed edits is written to disk after all lookups in that arm, preventing information transfer between tasks. Each arm gets a new TypeScript program. A fix passes only if the edited file has zero syntactic or semantic diagnostics and its SHA-256 equals the original Git source. All corrupt files are restored before the next arm. This checks edited files with transitive type information and explicit options in `projects.cjs`. It does not run full dependency installation, full-repository type checks, package CI or runtime tests. Unrelated files can lack third-party declarations.

## Accounting

`results.json` stores hashes and counts, edits, compiler errors before and after and all decisions. A response count is the size of the actual returned text in o200k_base tokens. Dynamic tokens add the serialized task, each tool request, all fallback reads, a proposed edit and compiler verification result. Cold tokens also include the compact JSON for the actual MCP instructions and tool declarations once per case. Native text reads have no SpannerCG startup cost. Each event is counted once and costs of failures remain in the numerator. The denominator is verified repairs. Tool framing, model reasoning, cache effects, repeated histories, and common host tool schemas are excluded. Reads and compiler checks are local. Timings are a single ordered pass with a shared prebuilt index and should not be used as performance claims.

## Reproduction

Use Node 24.24.0, TypeScript 5.9.3 and Python with tiktoken 0.14.0. Supply absolute paths to the built upstream and patched SpannerCG dist directories and a cases directory containing the repositories as `hono-wide`, `ky-wide`, `middleware-wide` and `zod-wide`. Exact repo identities and revisions are in `checkouts.tsv`. Existing clones are read only. The harness uses git archive and tar. Run from this directory.

```bash
set -eu
while IFS=$'\t' read -r key repo rev; do
  git init -q "$CASES/$key"
  git -C "$CASES/$key" fetch --depth=1 "https://github.com/$repo.git" "$rev"
done < checkouts.tsv
# Optional deterministic regeneration of tasks.json with the pinned TypeScript version
node select.cjs "$UPSTREAM" "$CASES"
echo 'ad31468161b9048c4aa43ebf2dc55a55b4c684e3aacd5e5f2986495478c0a606  tasks.json' | sha256sum -c -
node bench.cjs "$UPSTREAM" "$CASES" "$PATCHED"
python3 score.py
```

Raw source output is generated locally in `raw.jsonl` and excluded from the evidence kit.
