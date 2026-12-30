/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/**
 * Registry push (phase 2): derive symbol_defs/symbol_refs rows from the
 * overlay's persisted scip tables and converge the registry via its OWN
 * receipt wall (`registry_files`) — never the graph db's (design §4.2/F3:
 * each database diffs against itself). Fingerprints are the SAME composite
 * the graph push writes (computeFingerprint), so the two walls speak one
 * language. No ledger involvement: phase 3 adds claims/fencing around this.
 */
import type { QueryBuilder } from '../db/queries';
import { computeFingerprint, localSlabContext, MAX_MANIFEST_PATHS, type PushDiff } from '../db/spanner-push';
import { parseScipSymbol, symbolHash } from './symbol-parser';
import { RegistryStore, RegistryFileBundle } from './registry-store';

/** Rows the push reads straight off the local SQLite handle. */
interface RawSqlite {
  prepare(sql: string): { all(...args: unknown[]): unknown[] };
}

export interface RegistryPushResult {
  filesPushed: number;
  filesRemoved: number;
  defRows: number;
  refRows: number;
  unchanged: number;
  durationMs: number;
  skippedNodeIds?: number;
}

interface RegistryPushOptions {
  raw: RawSqlite;
  queries: QueryBuilder;
  store: RegistryStore;
  repoId: string;
  graphDatabase: string;
  /** Fence/liveness hook, called before each BatchWrite request (§4.3). */
  beforeRequest?: () => Promise<void>;
  /** Receipts inventory prefetched CONCURRENTLY with the graph push —
   *  receipts only ever advance and this job holds the claim, so a read
   *  started at claim time is exactly what a read here would return.
   *  Removes the registry inventory pull (~1 min at IntelliJ) from the
   *  critical path. */
  receiptsPromise?: Promise<Map<string, string>>;
  /** A claimed writer supplied the local snapshot after verifying repo placement. */
  diff?: PushDiff;
  /** Immutable graph scopes require the complete receipt delta at commit. */
  segments?: boolean;
  /** This writer's own last root proves that the scope holds no symbol rows. */
  symbolFree?: boolean;
}

export interface RegistryReceipts {
  upserts: ReadonlyMap<string, string>;
  removed: string[];
}

export async function pushRegistry(opts: RegistryPushOptions): Promise<RegistryPushResult> {
  const plan = await prepareRegistryPush(opts);
  await plan.write();
  return plan.result();
}

export async function prepareRegistryPush(opts: RegistryPushOptions) {
  const { raw, queries, store, repoId, graphDatabase, beforeRequest, receiptsPromise, diff } = opts;
  const tPush = Date.now();

  // A claimed push already verified placement before taking the lease.
  if (!diff && !opts.segments) await store.ensureRepo(repoId, { graphDatabase });

  // Local truth: every file's expected fingerprint (identical composite to
  // the graph push) — then diff against the REGISTRY's receipts.
  const { localByPath, scipHashByPath, version } = diff ?? localSlabContext(raw, queries);
  const receipts = await (receiptsPromise ?? store.getRegistryFiles(repoId, diff?.paths));
  const expected = new Map<string, string>();
  const changed: string[] = [];
  for (const [p, f] of localByPath) {
    const fp = computeFingerprint(f.contentHash, version, scipHashByPath.get(p));
    if (receipts.get(p) !== fp) {
      expected.set(p, fp);
      changed.push(p);
    }
  }
  const removed = (diff?.paths ?? [...receipts.keys()]).filter((p) => receipts.has(p) && !localByPath.has(p));
  const unchanged = (diff ? diff.unchanged + diff.allChanged.length : localByPath.size) - changed.length;
  const count = changed.length + removed.length;

  // Bundle the changed files from the overlay's persisted tables. Files with
  // no scip rows (uncovered, or no artifact at all) still get their receipt —
  // convergence is about files, not about whether they had symbols.
  // Defensive schema guard: `symbol_defs.node_id` and `symbol_refs.node_id` are
  // `STRING(64)` (real symbol node IDs are `<kind>:<32-hex>` <= 49 chars).
  const isValidRegistryNodeId = (id: string): boolean =>
    id.length > 0 && id.length <= 64 && Buffer.byteLength(id, 'utf8') <= 64;
  let defRows = 0;
  let refRows = 0;
  let skippedNodeIds = 0;
  const bundles: RegistryFileBundle[] = changed.map((p) => {
    const defs = queries.getScipDefsByFile(p).flatMap((d) => {
      if (!isValidRegistryNodeId(d.nodeId)) {
        skippedNodeIds++;
        return [];
      }
      const parsed = parseScipSymbol(d.symbolFull);
      if (!parsed) return [];
      return [{ symbolHash: symbolHash(parsed.symbolNorm), symbolNorm: parsed.symbolNorm, symbolFull: d.symbolFull, nodeId: d.nodeId, kind: d.kind }];
    });
    const refs = queries.getScipExtRefsByFile(p).flatMap((r) => {
      if (!isValidRegistryNodeId(r.nodeId)) {
        skippedNodeIds++;
        return [];
      }
      const parsed = parseScipSymbol(r.symbolFull);
      if (!parsed) return [];
      const versionRef = parsed.version && parsed.version.length <= 128 ? parsed.version : '.';
      return [{ versionRef, symbolHash: symbolHash(parsed.symbolNorm), symbolNorm: parsed.symbolNorm, symbolFull: r.symbolFull, edgeKind: r.edgeKind, nodeId: r.nodeId, occCount: r.occCount, firstLine: r.firstLine }];
    });
    // One row per (file, hash[, kind]) — PK discipline: distinct symbol_fulls
    // can normalize to one hash.
    const seenDef = new Set<string>();
    const dedupDefs = defs.filter((d) => { const k = d.symbolHash.toString('hex'); if (seenDef.has(k)) return false; seenDef.add(k); return true; });
    // Preserve every caller even when several versions share one index key.
    // Inline the common single-caller case. Keep the earliest site as the
    // representative for aggregate-only readers.
    const groups = new Map<string, RegistryFileBundle['refs'][number]>();
    for (const ref of refs) {
      const key = `${ref.symbolHash.toString('hex')}|${ref.edgeKind}`;
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { ...ref });
        continue;
      }
      const site = { nodeId: ref.nodeId, version: ref.versionRef, firstLine: ref.firstLine, occCount: ref.occCount };
      group.sites ??= [{ nodeId: group.nodeId, version: group.versionRef ?? '.', firstLine: group.firstLine, occCount: group.occCount }];
      group.sites.push(site);
      group.occCount += site.occCount;
      if (group.versionRef !== site.version) group.versionRef = '.';
      if ((site.firstLine ?? Infinity) < (group.firstLine ?? Infinity)) {
        group.nodeId = site.nodeId;
        group.firstLine = site.firstLine;
      }
    }
    const dedupRefs = [...groups.values()];
    // Do not let one pathological generated file make the registry row
    // unwriteable. Keep an explicitly aggregate-only result in that case.
    for (const ref of dedupRefs) {
      if (ref.sites && Buffer.byteLength(JSON.stringify(ref.sites)) > 512 * 1024) {
        delete ref.sites;
        delete ref.versionRef;
      }
    }
    defRows += dedupDefs.length;
    refRows += dedupRefs.length;
    return { path: p, fingerprint: expected.get(p)!, defs: dedupDefs, refs: dedupRefs };
  });
  if (skippedNodeIds > 0) {
    console.warn(`[SpannerCG] Skipped ${skippedNodeIds} SCIP symbol row(s) with invalid/oversized node_id (> 64 bytes).`);
  }

  // Pre-read existing keys for changed+removed (feeds in-group keyed deletes).
  const existing = opts.symbolFree ? {defKeys: new Map<string, Buffer[]>(), refKeys: new Map<string, Array<{ hash: Buffer; edgeKind: string }>>()}
    : await store.getExistingSymbolKeys(repoId, [...changed, ...removed]);
  // Row writers retain the 32-file fast path. A bounded segment writer
  // commits every receipt with its root or rejects the whole snapshot.
  const inline = !count || (count <= (opts.segments ? MAX_MANIFEST_PATHS : 32) && !defRows && !refRows &&
    existing?.defKeys.size === 0 && existing.refKeys.size === 0 &&
    !process.env.SPANNERCG_REGISTRY_GROUPS && process.env.SPANNERCG_TEST_REGISTRY_FAIL_AFTER === undefined);
  return {
    receipts: inline ? { upserts: expected, removed } : undefined,
    write: async () => {
      if (count) await store.pushFileBundles(repoId, bundles, removed, existing, beforeRequest);
    },
    result: (): RegistryPushResult => ({
      filesPushed: changed.length,
      filesRemoved: removed.length,
      defRows,
      refRows,
      unchanged,
      durationMs: Date.now() - tPush,
      ...(skippedNodeIds > 0 ? { skippedNodeIds } : {}),
    }),
  };
}
