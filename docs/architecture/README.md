# Spanner Code Graph

Spanner Code Graph (SpannerCG) helps you find who uses a function, see the exact lines that call it and choose which tests to run first. Your team publishes the links in Google Cloud Spanner so developers and coding agents can share them.

**What breaks if I change this function?**

![The call still connects the same two functions after three lines move it from line 40 to 43.](diagrams/a-moving-call.svg)

Move the call from line 40 to line 43. Your editor needs the new line, but `checkout` still calls `charge`. In one real TypeScript project, adding 28 lines triggered 27,314 graph changes. Why did a small edit cost so much?

[Read the illustrated PDF](spannercg-architecture.pdf) · [Get started](../../using-spannercg.md) · [Compare the experiments](#benchmark-comparisons)

## In this guide

- [What the graph does](#what-the-graph-does)
- [What we measure](#what-we-measure)
- [Finding code](#finding-code)
- [Reviewing a change](#reviewing-a-change)
- [Keeping the graph current](#keeping-the-graph-current)
- [When the code moves](#when-the-code-moves)
- [Publishing the change](#publishing-the-change)
- [What the developer gains](#what-the-developer-gains)

## What the graph does

### 1. Who calls this function?

Suppose you need to change a payment function called `charge`. Searching for the word finds comments and other functions with the same name. You want to see where `checkout` calls this particular function.

![The team publishes changes from Git. A developer uses the registry to find a repository, then reads the links and source for that revision.](diagrams/overview.svg)

**Your team builds the map once and keeps it current.** SpannerCG reads a version of the code from Git and records which functions call each other. We call this step indexing. The registry tells your agent which version is ready. The agent can return the exact file and line, even from a repository you have never cloned.

[User guide](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/using-spannercg.md) · [How the team publishes code](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/repo-management.md)

### 2. Which callers need a change?

Imagine changing `charge` so every caller must supply a currency. You need to find every caller, see which ones already pass a currency and decide where to test the change. Here is how one review could go.

![Checkout omits the currency. Invoicing supplies it. The refunds project has no index, so its impact remains unknown.](diagrams/payments.svg)

| Developer task | Start with | What to check |
| --- | ---: | ---: |
| Find uses | `callers` | File and line |
| Check a proposed upgrade | `verify-change` | New type errors |
| Choose tests to run first | `affected` | Test names |

**An empty answer can mean the project is missing.** The graph can show uses across indexed repositories you can access. For a TypeScript package, `verify-change` checks the proposed version in the local projects you choose. A project that already fails to compile gets an “unknown” result. A real upgrade showed why both steps matter.

[Find callers](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/using-spannercg.md) · [Check an upgrade](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/change-review/README.md) · [Order tests](https://github.com/cloudspannerecosystem/spannercg/pull/99)

### 3. All 187 tests passed. Was the upgrade safe?

We tried Zod 3.23.5 in `zod-to-json-schema`, a project that uses the library. SpannerCG found 28 files that imported Zod. TypeScript found one new error at `src/parsers/enum.ts`, line 11.

![The compiler caught a read-only array where callers expected a writable one. All 187 runtime tests passed.](diagrams/upgrade.svg)

| Step | What we asked | What we found |
| --- | ---: | ---: |
| Find uses | Who uses Zod? | 28 files |
| Check the upgrade | Does it compile? | 1 new error |
| Run the tests | Do the tests pass? | 187 passed |

**The caller promised a writable array.** Zod now returned a read-only array. Returning a copy fixed the error. Three test files called that exact function. We put them first in the test plan and kept the full suite. Even those three passed before the fix. The graph told us where to look. The compiler told us what broke.

[Zod upgrade](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/change-review/README.md) · [Test runs](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/change-review/runtime/runtime-controls.md) · [Compiler output](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/change-review/consumers/zod.json)

## What we measure

### 4. When does the clock stop?

If you ask who calls a function, the clock stops when the correct answer appears. If you just pushed a change, the answer must also reflect the new code. A fast reply from yesterday’s graph can send you to the wrong line.

![Measure indexing and publication, then include the first lookup. Measure follow-up questions separately.](diagrams/clocks.svg)

| Question | Measure | Why it matters |
| --- | ---: | ---: |
| Is it right? | Wrong or missing links | Trust the answer |
| Is it current? | Time to publish | See the latest edit |
| Is it fast? | First and later lookups | See setup costs |

**We measured slow requests as well as typical ones.** The median (p50) is the middle time. If p95 is 200 ms, 95% of requests finished in 200 ms or less. We use p99 to see the slowest 1%. We also count reads, writes, bytes and text sent to agents. Fewer writes can explain a gain. They cannot tell us how long anyone waited.

[Read measurements](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/scale-replay/README.md) · [Timing definitions](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/README.md) · [Correctness checks](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/validation.md)

### 5. What work can we safely skip?

Our goal was to make updates 100× faster without losing a single correct link or slowing down queries. We started by looking for work we could skip on both sides of the graph.

![Both versions process the same six initial builds and 29 updates. Each result is compared with a clean rebuild.](diagrams/replay.svg)

| For each comparison | Kept the same | Checked again |
| --- | ---: | ---: |
| Find code | Question and revision | Answer and order |
| Publish an edit | Git history | Fresh rebuild |
| Resolve a call | Source and types | Compiler target |

**Each experiment compares the same work before and after.** The main test replayed six initial builds and 29 updates on a local Spanner emulator. We used 4–19 files at a time from Kubernetes, Hono, Zod, TypeScript and Guava. We also tested individual tasks, starting with a simple one. Open a file when you know its path.

[Git revisions](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/segments/replay/revisions.json) · [Experiment design](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/README.md) · [Integration record](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/develop.md)

## Finding code

### 6. Why list every file to open one?

You already know the repository and file path. When the saved directory expired, the reader could list every repository, list the files and start search before showing a few lines. We used the two names as lookup keys instead.

![An exact file lookup goes straight to the repository and path, skipping directory listings and search setup.](diagrams/exact-file.svg)

| 268 files in Hono | Before | Direct lookup |
| --- | ---: | ---: |
| Repository and file lists | 16 and 268 | 0 and 0 |
| Typical file lookup | 138 ms | 134 ms |
| Slow file lookup, p99 | 2,703 ms | 371 ms |

**Most requests were already quick.** The gain came from avoiding the occasional long wait. The same 268 requests returned identical answers. That raised a similar question about functions. If a developer already knows a function’s exact name, why prepare to rank thousands of other names?

[File timings](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/scale-replay/README.md) · [Direct file lookup](https://github.com/cloudspannerecosystem/spannercg/pull/111)

### 7. Why did the next search get slower?

We used the existing name index for an exact match. A search for similar names still needs the full list to rank results. We delayed building that list until someone asked for a ranked search.

![Exact names can use an existing index. The first ranked search still needs all names to score the best matches.](diagrams/rank.svg)

| Hono search | Before | Build on demand |
| --- | ---: | ---: |
| Search builds for 100 exact names | 100 | 0 |
| First exact lookup, median | 213.1 ms | 76.6 ms |
| Next ranked lookup, median | 2.6 ms | 210.3 ms |

**The fast exact lookup moved some work to the next search.** We timed the next search separately. In a follow-up Hono test, storing each name’s details together made that first ranked search easier to prepare. Its p99 fell from 988 to 345 ms at a cost of about 1 MiB of storage. The next question was how far a search should reach.

[Paired searches](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/scale-replay/README.md) · [Exact name change](https://github.com/cloudspannerecosystem/spannercg/pull/112) · [Search index design](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/design/bounded-repository-reads.md)

### 8. Which repositories need to open?

Opening a file needs one repository. A status page needs counts for many. To find teams using a library, you need only the matching callers you can access. We gave each question a different way to read the data.

![Status reads a saved summary. File reads stay inside one repository. Cross-repository searches filter by access before returning a page.](diagrams/scope.svg)

| Separate checks | Sample | Result |
| --- | ---: | ---: |
| Status summaries | 50,000 entries | 500 pages |
| Identical paths in shared storage | 200 requests | 200 correct files |
| Callers within allowed projects | 400 pages | 40,000 matches |

**The status page now reads totals saved with each update.** In a shared database, the repository ID keeps identical paths apart. We check access before choosing which callers appear on a page. These tests used generated data. In real projects we found a different source of waste. Many changed files led to the same tests.

[Test setup](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/scale-replay/README.md) · [Summaries](https://github.com/cloudspannerecosystem/spannercg/pull/113) · [Shared storage](https://github.com/cloudspannerecosystem/spannercg/pull/114) · [Access checks](https://github.com/cloudspannerecosystem/spannercg/pull/115)

## Reviewing a change

### 9. Which tests should I run first?

Finding one nearby test lets us stop at the first match. Listing every affected test takes a wider search. In Hono, 151 changed paths led to many of the same callers. We kept the full list and shared the search.

![Stop once a test appears. When three files lead to the same caller, look up its callers only once.](diagrams/shared-walk.svg)

| Hono change | Separate walks | Shared walk |
| --- | ---: | ---: |
| Caller lists read | 3,884 | 262 |
| Suggested test paths | 166 | 166 |
| Time to find them, median | 604 ms | 34 ms |

**The same 166 suggestions arrived 17.7× faster.** Across eight real changes we read 1,182 lists instead of 6,376. When paths barely overlapped, one search slowed from 1.76 to 2.15 ms. In the separate nearby-test example, stopping at the first level with a match reduced the rows read from 3,331 to 20.

[Hono changes](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/change-review/affected/real.jsonl) · [Shared walk](https://github.com/cloudspannerecosystem/spannercg/pull/97) · [Nearby tests](https://github.com/cloudspannerecosystem/spannercg/pull/88)

### 10. Did the agent get the whole function?

A developer asked for the method `calculateRetryDelay` in Ky. The broad answer used 4,609 tokens, or pieces of text, yet left out part of the method. A focused lookup returned all 76 lines in 997 tokens.

![A request for `calculateRetryDelay` returns the complete method when the name is unique and the source is current. Otherwise the agent gets the wider search.](diagrams/focus.svg)

| 96 known names | Broad search | Focused answer |
| --- | ---: | ---: |
| Complete definitions | 79 | 96 |
| Tokens in the answers | 474,167 | 35,961 |
| Hints about relevant tests | 55 | 57 |

**A shorter answer helped because it kept the code.** Focus mode works when the name matches one method in a current local file. It kept the method and test hints. A direct lookup took even fewer tokens but omitted the hints. On the next turn the agent might still have the method. Why send it again?

[Query examples](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/using-spannercg.md) · [Recorded lookups](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/agent-cost/context/lookup.json) · [Focus mode](https://github.com/cloudspannerecosystem/spannercg/pull/103)

### 11. What can the next question reuse?

An agent may still have the function it just read. A developer comparing three upgrades already knows whether the project compiles with the installed version. Repeating either task wastes time or space.

![The agent can refer to code it still has. The upgrade checker can share the installed version across three checks.](diagrams/repeat.svg)

| Separate trials | Repeat everything | Reuse valid work |
| --- | ---: | ---: |
| Tokens in 3 chats of 4 turns | 59,178 | 53,382 |
| 16 version checks, mean time | 45.13 s | 25.34 s |
| Compiler report, tokens | 8,320 | 6,906 |

**What makes a previous answer safe to reuse?** The agent must still have the exact text and permission to read it. The compiler can share the installed check within one run, but checks every proposed version afresh. All 12 replies could be restored exactly, and all 16 upgrade decisions matched. We applied the same test to the index itself.

[Experiments](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/agent-cost/README.md) · [Saved source](https://github.com/cloudspannerecosystem/spannercg/pull/107) · [Version checks](https://github.com/cloudspannerecosystem/spannercg/pull/102) · [Error messages](https://github.com/cloudspannerecosystem/spannercg/pull/105)

## Keeping the graph current

### 12. Which parts of an index stay valid?

Changing one file used to make the indexer replace compiler records for every file. Comparing source text alone would miss another case. An import can point to a different function even when the calling file stays the same.

![Three checks let the indexer safely reuse compiler results, files and search data.](diagrams/reuse.svg)

| Three small tests | Before | After |
| --- | ---: | ---: |
| Compiler records replaced, by file | 128 | 1 |
| Direct reads of source files | 257 | 2 |
| Search after build or reopen | 3,345 ms | 176 ms |

**Each shortcut needs its own check.** We compared the compiler’s answers for each file, verified Git history before skipping reads and checked access before opening a saved search index. The search test covered three queries over 250,000 names on one machine. The first build still costs time. Could we skip copying the source tree too?

[Compiler changes](https://github.com/cloudspannerecosystem/spannercg/pull/89) · [Git checks](https://github.com/cloudspannerecosystem/spannercg/pull/92) · [Search timing](https://github.com/cloudspannerecosystem/spannercg/pull/91)

### 13. Read the exact commit once

For each update we asked Git which paths changed, then read the contents of those files directly from the commit. The indexer and the source viewer used the same bytes. This kept the displayed lines in step with the links.

![Read the changed files once from a particular Git commit. Use those bytes to update the graph and serve the source.](diagrams/git.svg)

| Git experiment | Workload | Observed |
| --- | ---: | ---: |
| Full directory listings | 29 updates | 0 |
| File contents read from Git | 29 updates | 59 |
| Files reused after parsing | Hono restart | 18 of 19 files |

**An unchanged file can call a different function.** A library can export a different close method under the same name. We could reuse the list of calls written in a file, but had to check their targets again. How would we know that the indexer had chosen the right close method?

[Git reader](https://github.com/vamsiramakrishnan/spannercg/pull/5) · [What triggers a recheck](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/ingestion.md) · [Recorded Git inputs](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/observations.csv)

### 14. Two builds can agree and both be wrong

We compared the updated graph with one built from scratch. They agreed on every link. Then we asked TypeScript about ten calls to `api.close()`. Both graphs pointed all ten at the wrong method.

![Matching a name alone can choose a different close method. The compiler checks which declaration the caller uses.](diagrams/targets.svg)

| Seven TypeScript files | Name matching | Compiler check |
| --- | ---: | ---: |
| Right target out of 4,836 | 2,072 | 4,610 |
| Share of targets found | 42.8% | 95.3% |
| Wrong targets across 7,901 calls | 2,577 | 0 |

**We stopped guessing when a method was missing.** Two files were missing. We left those ten calls unresolved until we added the files, then found all ten targets. Of 7,901 calls we checked, 4,836 pointed into the seven indexed files. We found 4,610 and missed 226. We kept this check as we worked on publishing faster.

[Ten calls](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/segments/typescript-proof.json) · [Compiler comparison](https://github.com/vamsiramakrishnan/spannercg/pull/5) · [Wider check](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/README.md)

### 15. Why did one edit need two full lists?

To publish one changed file, the writer fetched a list of every file in the graph and a second list from the registry. We kept a local log of changed files and checked that the previous publication still matched.

![A saved list of changed files lets the writer look up just those files if it can prove it starts from the last published version.](diagrams/journal.svg)

| One edit in a 2,000-file test | Before | With change log |
| --- | ---: | ---: |
| Rows returned per list | 2,000 | 1 |
| Graph list lookup, p99 | 120 ms | 23 ms |
| Whole update to Spanner, p99 | 1,253 ms | 1,239 ms |

**Fetching shorter lists barely changed the total time.** We next looked at how the writer removed old links. In a separate Hono test, using the existing indexes for cleanup and checking the specific repository cut the median from 1,737 to 384 ms. Could we avoid removing unchanged links in the first place?

[Two lists](https://github.com/cloudspannerecosystem/spannercg/pull/116) · [Whole update](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/scale-replay/README.md) · [Hono comparison](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/push-replay/README.md) · [Cleanup](https://github.com/cloudspannerecosystem/spannercg/pull/118)

### 16. Leave unchanged callers alone

Replacing a whole file can remove a function and the links pointing to it. The writer then has to put those links back. We gave functions stable IDs and compared their old and new records before writing.

![Compare the old and new records. Leave identical links alone, write changes and remove links that disappeared.](diagrams/patch.svg)

| 29 updates | Before | Write differences |
| --- | ---: | ---: |
| Incoming links restored | 482 | 0 |
| Groups of changes | 2,902 | 83 |
| Batch requests sent | 131 | 44 |

**One request could already carry many groups.** The group count fell by a factor of 35. The 29 updates went from 73.55 to 60.75 seconds, a 1.21× gain. In the slowest TypeScript edit, 28 new lines triggered 27,314 graph changes. Before changing the format, we also tested whether more workers could help.

[Paired replay](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/results.md) · [How the writer compares rows](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/ingestion.md) · [The 28-line edit](https://github.com/microsoft/TypeScript/commit/fa381208a351c8293d38ea796aed80374e92b87a)

### 17. Would three workers finish sooner?

Each repository has its own history. Workers can read different repositories at once, but each must publish its commits in order. We tried one worker and then three on the same 15 commits.

![Three workers index separate repositories at the same time, then publish one revision at a time on the emulator.](diagrams/workers.svg)

| Three repositories | One worker | Three workers |
| --- | ---: | ---: |
| Total time | 41.90 s | 41.70 s |
| Commit order | Preserved | Preserved |
| Final result | Reference | Matched |

**The workers still waited to publish.** Trying to publish at the same time exhausted the local emulator’s retries. We let workers index in parallel and queued the writes. That test says little about hosted Spanner. It did show why more workers could not remove the work inside one expensive edit. We went back to those 28 lines.

[Worker measurements](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/fleet.csv) · [Failure and retry](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/results.md) · [Run the workers](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/ingestion.md)

## When the code moves

### 18. How did 28 lines cause 27,314 changes?

In TypeScript commit `fa38120`, 28 lines were inserted across three files. We had already given functions stable IDs. But a link between two functions still used the line and column as part of its key.

![After a three-line insertion a key that includes the line changes. A key based on the caller, target and order stays put.](diagrams/keys.svg)

| Same TypeScript edit | Line in key | Stable key |
| --- | ---: | ---: |
| Full records written | 13,809 | 14 |
| Records deleted | 13,505 | 0 |
| Location fields updated separately | 0 | 14,098 |

**We stopped recreating links. We still rewrote each address.** We identified a call by who called whom, the kind of link and its order among matching calls. A line shift left that key intact. Publication dropped from 9.70 to 6.49 seconds. Yet thousands of calls had moved together. Could we record the shift once for all of them?

[TypeScript edit](https://github.com/microsoft/TypeScript/commit/fa381208a351c8293d38ea796aed80374e92b87a) · [Stable keys](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/coordinates.md) · [How repeated calls are handled](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/ingestion.md)

### 19. Record one shift for a whole range

If three lines appear above line 40, a call on line 20 stays put. Calls on lines 40 and 41 move to 43 and 44. We stored that rule with the file. The reader uses it to recover each call’s exact line and column.

![One rule moves the calls on lines 40 and 41 to lines 43 and 44. The earlier call on line 20 stays put.](diagrams/positions.svg)

| Same 28-line edit | Separate updates | File maps |
| --- | ---: | ---: |
| Location-only writes | 14,098 | 0 |
| Total graph changes | 14,112 | 14 |
| Time from Git to publication | 23.059 s | 13.799 s |

**1,008× fewer changes made this edit 1.67× faster.** The real edit needed 16 rules in three files, just 430 bytes. The writer still read source and checked calls. Other edits split ranges, so 777 location writes remained across 29 updates. And now the reader needed the file’s rules. We checked whether opening a caller got slower.

[File map measurements](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/position-maps.md) · [How to recover exact locations](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/ingestion.md)

### 20. Did faster writes slow down the editor?

A reader opening a graph for the first time had to fetch the calls, then ask for the position map. We returned both in one database request so that the link and its location came from the same revision.

![A new reader can fetch a call and its location rule in one database request and keep the rule for later.](diagrams/reader.svg)

| Caller lookup | Two requests | Combined |
| --- | ---: | ---: |
| Database requests on first use | 2 | 1 |
| First lookup, median | 35.27 ms | 22.36 ms |
| First lookup, p95 | 61.76 ms | 62.98 ms |

**We removed a request. Some slow queries stayed slow.** In a separate check of calls going out of a function, p99 rose from 48.51 to 98.67 ms. Some earlier slow calls returned no links at all, so they could not have fetched a map. We could explain one extra request. We could not blame every slow answer on it.

[Reader timings](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/latency/README.md) · [Earlier read samples](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/map-reads.csv) · [Traces](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/latency/trace/summary.json)

## Publishing the change

### 21. What was the indexer doing twice?

The maps removed thousands of writes, yet the full 35-revision run improved only 1.17×. We timed the remaining work and found repeated database setup and compiler checks on files whose inputs had stayed the same.

![Reusing one background worker, saved compiler results and an existing commit removed three sources of repeated work.](diagrams/profile.svg)

| Work we counted | Before | After |
| --- | ---: | ---: |
| New background workers | 85 | 0 |
| Compiler requests on one commit | 14,544 | 141 |
| Separate registry batches on updates | 26 | 0 |

**One commit got 8.51× faster. The previous one barely moved.** On `89f3317`, reusing earlier answers cut total time from 6.591 to 0.775 seconds. We still checked for changed imports and types. The 28-line edit touched the callers themselves, so it still took about 5.6 seconds. In the combined trial, publication alone took 23.4 seconds.

[What we timed](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/latency/README.md) · [Reuse rules](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/ingestion.md) · [Reader and writer changes](https://github.com/cloudspannerecosystem/spannercg/pull/120)

### 22. What must finish before anyone reads?

Even a small update had to reserve a job, save the code and tell readers which version was ready. We combined steps within each database. For small edits, five transactions and a separate batch became three transactions in PR #121.

![The earlier three-step update reserved a job, committed the graph, then published the revision. The current row writer also marks the graph ready.](diagrams/commits.svg)

| 29 updates in PR #121 | Before | After |
| --- | ---: | ---: |
| Transaction calls | 145 | 90 |
| Separate batches of graph writes | 35 | 12 |
| Time to publish | 12.050 s | 9.918 s |

**The estimated size of the writes stayed at 4.41 MB.** Today the default writer stores links in rows. It adds a fourth transaction to mark the graph ready after the registry commits. This protects readers if a writer stops midway. To reduce the data itself, we tried sharing unchanged pieces between versions.

[Three-step trial](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/publication/README.md) · [Current four steps](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/ingestion.md) · [Recovery tests](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/validation.md)

### 23. What if two versions share their code?

We tried storing each file in three pieces called segments. One holds the links, one holds positions and one holds the source. Each revision lists the pieces it needs. If only line numbers change, the new list can point to the old links.

![Two published versions share pieces A and C. The second version writes a replacement only for B.](diagrams/segments.svg)

| 35 revisions | Earlier rows | Segments |
| --- | ---: | ---: |
| Explicit graph writes and deletes | 52,731 | 345 |
| Estimated graph bytes | 22.22 MB | 3.38 MB |
| Time to publish | 16.710 s | 5.831 s |

**A fresh reader still had to load every piece.** The reader checked the pieces and built a local database using SQLite. Repeated questions became cheap. A developer asking just one question paid for the whole graph. Old pieces also stayed on disk. The last versions needed 1.65 MB of the 3.34 MB retained.

[Storage design](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/docs/graph-segments.md) · [Initial experiment](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/segments/README.md) · [Integrated trial](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/README.md)

## What the developer gains

### 24. Did developers get the answer sooner?

Updating the graph 29 times took 18.992 seconds with rows and 16.427 with segments. Then we opened each version and asked who called a function. The first lookup took back nearly all the time we saved.

![Across 29 changes, 2.565 seconds saved writing the graph became 0.128 seconds saved after the first lookup.](diagrams/first-answer.svg)

| Segment trial | Earlier rows | Segments |
| --- | ---: | ---: |
| Open and find callers, p95 | 82.260 ms | 287.059 ms |
| Ask again, p95 | 33.402 ms | 0.185 ms |
| 29 updates plus first lookups | 19.996 s | 19.868 s |

**The difference was 128 ms across all 29 updates.** Keeping the graph open helped on repeat questions. For a single lookup, the difference was tiny. The current row writer also got slower in its own trial, from 39.244 to 42.692 seconds over 35 revisions. The two trials used different ways to open the graph, so each has its own baseline.

[Both comparisons](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/README.md) · [Reader measurements](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/segments/final.jsonl.reads) · [Default rows](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/rows/results.json)

### 25. What would it take to reach 100×?

The earlier version in the segment trial took 40.335 seconds for all 35 revisions. A 100× improvement would mean finishing them all in about 0.403 seconds. The new version spent 23.408 seconds on local work alone.

![Local indexing took 23.408 of the 29.239 seconds, far over the 0.403-second target even before publication.](diagrams/time-budget.svg)

| Checks in each integrated trial | Expected | Observed |
| --- | ---: | ---: |
| Published versions vs. fresh builds | 35 | 35 matched |
| Queries checked in order | 521 pairs | 521 matched |
| Correct TypeScript links | 4,836 | 4,610 found |

**Can we answer one question without rebuilding everything?** Our next test is to reuse checks for unchanged callers and load just the pieces needed for the first answer. We would time the first lookup, repeat it, check the exact line and compare the target with the compiler. The 100× goal remains open. So do 226 missing links.

[Latest evidence](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/README.md) · [Test coverage](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/validation.md) · [Open work](https://github.com/vamsiramakrishnan/spannercg/issues)

## Benchmark comparisons

Each row compares two builds on the same 35 revisions, from reading Git through publishing the graph. It excludes the first lookup. A ratio below 1 means the new build took longer. Host conditions and starting versions varied between trials. Compare across each row, never down a column.

| Change | Earlier build | New build | Ratio |
| --- | ---: | ---: | ---: |
| [Stable function IDs and fewer writes](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/results.md) | 116.822 s | 102.035 s | 1.14× |
| [Separate a call from its location](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/coordinates.md) | 108.882 s | 105.205 s | 1.035× |
| [Store rules for lines that move](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/position-maps.md) | 122.992 s | 105.267 s | 1.17× |
| [Reuse checks and combine reads](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/latency/README.md) | 76.401 s | 53.741 s | 1.42× |
| [Combine small writes](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/publication/README.md) | 58.889 s | 55.797 s | 1.06× |
| [Integrated row writer](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/README.md#default-rows) | 39.244 s | 42.692 s | 0.92× |
| [Integrated segment writer](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/README.md#opt-in-segments) | 40.335 s | 29.239 s | 1.38× |

### How large was the test?

The integrated trials used a local Spanner emulator. Of 50,000 repository slots, 49,988 held a single test file. The remaining 12 held the two versions of six sets of files from five real repositories. These measurements cannot establish how a hosted service would perform with 50,000 active projects.

### What stayed open

Rows remain the default. Segments are optional and use a separate reader. The tests covered selected files, with a small number of repeated questions. We saw slower first reads and missing TypeScript links. We did not meet the goal of a 100× speedup with no loss of accuracy or query speed.

[Reproduce the trials](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/README.md#reproduce) · [Read the test results](https://github.com/vamsiramakrishnan/spannercg/blob/c1caf1d71aa505d5f2b99cb0cedf515de7f45be6/benchmarks/ingestion/develop/validation.md) · [Back to the guide](#in-this-guide)
