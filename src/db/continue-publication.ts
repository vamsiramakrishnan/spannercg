/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/**
 * The ordinary case of publishing: this clone made the last publication, and
 * a few files changed since. Everything to send is then known locally, so
 * Spanner is only asked whether that is still true.
 *
 * Two databases cannot commit together. The sequence is the shortest that
 * keeps the old cut readable until the registry accepts the new one:
 *
 *   1. Lock and check the repository row, and the graph's fence.
 *   2. Commit the graph, marked as unfinished.
 *   3. Commit the registry. Lock the graph's mark meanwhile.
 *   4. Mark the graph as ready.
 *
 * A crash at any point leaves what the claimed path already recovers from.
 */
import { execFileSync } from 'child_process';
import type { PushResult } from './spanner-push';
import type { GraphPatch, PatchStats, SpannerStore } from './spanner-store';
import type { SqliteDatabase } from './sqlite-adapter';
import type { QueryBuilder } from './queries';
import type { JobLedger } from '../registry/job-ledger';
import { aggregateMetadata, boundedMetadata, bundleReader, clearPublishedDirtySet, computeFingerprint, gitHead,
  lifecycleMetadata, localSlabContext, readBodies } from './spanner-push';
import { beginPushManifest, checkpoint } from './push-manifest';
import { positionMaps } from '../extraction/extraction-version';
import { shouldStoreSource } from './spanner-config';
import { encodeStatusSummary } from '../registry/status-summary';
import { testSeam } from '../registry/test-seams';
import { tlog } from '../ui/timing-log';

interface Writer {
  raw: SqliteDatabase;
  queries: QueryBuilder;
  store: SpannerStore;
  ledger: JobLedger;
  projectRoot: string;
  repoId: string;
  database: string;
  storeSource?: boolean;
  /** Identifies the destination and policy in the local checkpoint. */
  target: string;
  jobId: string;
}

/** Undefined if nothing was written and the claimed path must decide. */
export async function continuePublication(w: Writer): Promise<PushResult | undefined> {
  const { raw, queries, store, projectRoot, repoId, jobId } = w;
  const last = checkpoint(raw, w.target);
  if (!last || positionMaps() || queries.partialGraph || process.env.SPANNERCG_REGISTRY_GROUPS ||
      process.env.SPANNERCG_TEST_REGISTRY_FAIL_AFTER !== undefined) return;
  const head = gitHead(projectRoot);
  if (head !== last.sha && !(head && last.sha && isAncestor(projectRoot, last.sha, head))) return;

  const started = Date.now();
  const epoch = last.epoch + 1;
  const taken = raw.transaction(() => capture(w, last, head))();
  if (!taken) return;
  const { manifest, entries, summary, receipts, result } = taken;

  let sent = false, graph: Promise<string | undefined> | undefined;
  try {
    // Compile the rows while the first round trip is under way.
    let checked!: (ok: boolean) => void;
    const registryChecked = new Promise<boolean>(resolve => { checked = resolve; });
    const patch = compile(w, taken);
    patch.catch(() => undefined);
    graph = store.continuePublication({ fenceKey: `writer_epoch:${repoId}`, epoch: last.epoch, job: last.job }, async () => {
      const change = await patch;
      if (!change || !await registryChecked) return;
      await testSeam('graph-slab', projectRoot);
      return { entries: { ...manifest.unpublished!(entries), push_manifest_job: jobId }, apply: change.apply };
    }, () => { sent = true; });
    graph.catch(() => undefined);

    let accept!: (ok: boolean) => void;
    const accepted = new Promise<boolean>(resolve => { accept = resolve; });
    let finished: Promise<boolean> | undefined;
    const handle = w.ledger.continueRows({ repoId, database: w.database, epoch: last.epoch, head: last.sha }, jobId);
    const registry = w.ledger.commitPoint(handle, { targetSha: head, artifactCarried: false, summary, receipts }, async () => {
      checked(true);
      const token = await graph;
      if (!token) return false;
      await testSeam('before-commit', projectRoot);
      finished ??= store.finishPublication(token, accepted);
      finished.catch(() => undefined);
      return true;
    });
    let committed = false;
    try { committed = await registry; } finally { checked(false); accept(committed); }
    if (!committed) {
      if (await graph) throw Error('Stopped: another indexing run has taken over this repo. Its results win, and the next update reconciles.');
      manifest.restore!();
      return;
    }
    if (!await finished) throw Error('Graph publication superseded');
    result.registry!.durationMs = Date.now() - started;
  } catch (err) {
    await graph?.catch(() => undefined);
    if (!sent) manifest.restore!();
    throw err;
  }
  clearPublishedDirtySet(raw, taken.ctx);
  manifest.commit!(entries, true);
  tlog(`[push-timing] continued epoch ${last.epoch} as ${epoch}: ${Date.now() - started}ms`);
  return result;
}

/** Read all that will be sent in one SQLite transaction. Later edits belong to the next publication. */
function capture(w: Writer, last: { epoch: number; sha: string | null; job: string }, head: string | null) {
  const { raw, queries, projectRoot, repoId, jobId, storeSource } = w;
  // Compiler rows also live in the registry and follow their own policy.
  if (raw.prepare(`SELECT 1 FROM files WHERE scip_doc_hash IS NOT NULL UNION ALL
      SELECT 1 FROM scip_defs UNION ALL SELECT 1 FROM scip_ext_refs LIMIT 1`).get()) return;
  const manifest = beginPushManifest(raw, { target: w.target, jobId, epoch: last.epoch + 1, targetSha: head,
    priorJob: last.job, priorSha: last.sha });
  const give = () => { manifest.restore?.(); return undefined; };
  if (!manifest.paths) return give();
  const bases = manifest.bases!(manifest.paths);
  const [dirtySnapshot] = raw.prepare("SELECT value, updated_at FROM project_metadata WHERE key='push_dirty_files'")
    .all() as { value: string; updated_at: number }[];
  if (!bases) return give();
  const local = localSlabContext(raw, queries, manifest.paths);
  const fingerprint = (f: { contentHash: string }) => computeFingerprint(f.contentHash, local.version, undefined);
  const changed = manifest.paths.filter(p => local.localByPath.has(p));
  const removed = manifest.paths.filter(p => !local.localByPath.has(p) && bases.get(p));
  const source = changed.filter(p => bases.get(p)?.file.contentHash !== local.localByPath.get(p)!.contentHash);
  const receipts = { removed, upserts: new Map(source.map(p => [p, fingerprint(local.localByPath.get(p)!)])) };
  let summary: string | undefined;
  const entries = {
    ...lifecycleMetadata(queries, projectRoot, { storeSource }, head),
    ...aggregateMetadata(queries, [...changed, ...removed], stats => {
      summary = encodeStatusSummary(raw, stats, last.epoch + 1, head, w.database, repoId);
    }),
  };
  if (!boundedMetadata(entries)) return give();
  const [{ n: files }] = raw.prepare('SELECT count(*) AS n FROM files').all() as [{ n: number }];
  const patch: PatchStats = { base: 'journal', beforeRows: 0, afterRows: 0, upserts: 0, deletes: 0, auxiliary: 0,
    estimatedBytes: 0, groups: 0 };
  const result: PushResult = { filesPushed: changed.length, filesDeleted: removed.length, unchanged: files - changed.length,
    edgesRestored: 0, splitPointsAdded: 0, patch, registry: { filesPushed: source.length, filesRemoved: removed.length,
      defRows: 0, refRows: 0, unchanged: files - source.length } };
  return { manifest, entries, summary, receipts, result, patch, removed, source, ctx: { ...local, dirtySnapshot } as never as
    Parameters<typeof clearPublishedDirtySet>[1], bundles: changed.map(bundleReader(raw, local)),
    prior: [...bases.values()].flatMap(b => b ?? []),
    bodies: shouldStoreSource(projectRoot, storeSource) ? readBodies(projectRoot, source, local.localByPath) : [] };
}

/** The rows to change, or undefined if they exceed one transaction. */
async function compile(w: Writer, c: NonNullable<ReturnType<typeof capture>>): Promise<{ apply?: GraphPatch } | undefined> {
  const change: { apply?: GraphPatch } = {};
  if (!c.bundles.length && !c.removed.length) return change;
  const split = Error('Too large for one transaction');
  try {
    const complete = await w.store.patchBundles(c.bundles, c.bodies, async () => { throw split; }, {
      prior: c.prior, removed: c.removed, bodyPaths: c.source, stats: c.patch,
      commit: async apply => { change.apply = apply; return true; },
    });
    return complete ? change : undefined;
  } catch (err) {
    if (err === split) return;
    throw err;
  }
}

function isAncestor(cwd: string, from: string, to: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', from, to], { cwd, stdio: 'ignore', timeout: 5_000 });
    return true;
  } catch { return false; }
}
