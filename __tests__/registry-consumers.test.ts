/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

import { expect, it, vi } from 'vitest';
import { RegistryStore, type ConsumerRow } from '../src/registry/registry-store';
import { pushRegistry } from '../src/registry/registry-push';
import { renderConsumers } from '../src/mcp/consumers';
import { parseScipSymbol, symbolHash } from '../src/registry/symbol-parser';

const symbol = 'scip-x npm shared 1.0 util().';
const norm = parseScipSymbol(symbol)!.symbolNorm;
const allowedRepoIds = ['a', 'b'];

it('rejects invalid consumer queries and skips empty scopes without a round trip', async () => {
  const q = vi.fn();
  const store = Object.assign(Object.create(RegistryStore.prototype), { q }) as RegistryStore;
  await expect(store.lookupConsumers('local 1', { allowedRepoIds })).rejects.toThrow(/global SCIP/);
  for (const limit of [0, 1.5, 1001]) {
    await expect(store.lookupConsumers(symbol, { allowedRepoIds, limit })).rejects.toThrow(/page size/);
  }
  expect(await store.lookupConsumers(symbol, { allowedRepoIds: [] })).toEqual({ consumers: [], next: null });
  expect(q).not.toHaveBeenCalled();
});

it('scopes the query before LIMIT, advancing by the last returned key and preserving unknown versions', async () => {
  const row = { repo_id: 'a', file_path: 'a.ts', edge_kind: 'calls', node_id: 'n', first_line: null, occ_count: '2' };
  const last = { ...row, edge_kind: 'uses', version_ref: null };
  const q = vi.fn().mockResolvedValueOnce([{ ...row, version_ref: '1.0' }, last]).mockResolvedValueOnce([last]);
  const store = Object.assign(Object.create(RegistryStore.prototype), { q }) as RegistryStore;
  const first = await store.lookupConsumers(symbol, { allowedRepoIds, limit: 1 });
  expect(q).toHaveBeenCalledWith(expect.stringMatching(/symbol_norm = @norm AND repo_id IN UNNEST.*[\s\S]*LIMIT @lim/),
    { hash: symbolHash(norm), norm, allowed: allowedRepoIds, lim: 2 });
  expect(first.consumers).toMatchObject([{ versionMatch: 'exact', occCount: 2 }]);
  expect(first.next).toEqual({ symbol, repoId: 'a', filePath: 'a.ts', edgeKind: 'calls' });
  await expect(store.lookupConsumers(symbol + 'x', { allowedRepoIds, after: first.next! })).rejects.toThrow(/cursor/);
  expect(await store.lookupConsumers(symbol, { allowedRepoIds: [], after: first.next! })).toEqual({ consumers: [], next: null });
  expect(q).toHaveBeenCalledTimes(1);
  const second = await store.lookupConsumers(symbol, { allowedRepoIds, limit: 1, after: first.next! });
  expect(q).toHaveBeenLastCalledWith(expect.stringContaining('edge_kind > @kind'),
    expect.objectContaining({ repo: 'a', path: 'a.ts', kind: 'calls' }));
  expect(second).toMatchObject({ consumers: [{ edgeKind: 'uses', versionMatch: 'unknown' }], next: null });
});

const roots = [{ id: 'def', name: 'charge', filePath: 'pay.ts' }];
const row: ConsumerRow = {
  definition_id: 'def', definition_path: 'pay.ts', symbol_full: 'scip-ts npm pay 1.0 charge().',
  repo_id: 'shop', graph_database: 'cg-shop', head_sha: '123', file_path: 'order.ts',
  edge_kind: 'references', version_ref: '.', node_id: 'a', occ_count: 4, first_line: 1, available: true,
  sites: JSON.stringify(['a', 'b', 'c'].map((nodeId, i) => ({
    nodeId, version: i === 2 ? '2.0' : '1.0', firstLine: i + 1, occCount: i === 2 ? 2 : 1,
  }))),
};
const read = vi.fn(async (_db: string, ids: string[]) =>
  new Map(ids.map(id => [id, { name: 'caller' + id, filePath: 'order.ts' }])));

it('checks graph access once for three callers of two package versions', async () => {
  const answer = await renderConsumers(roots, [row], read);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith('cg-shop', ['a', 'b', 'c'], '123');
  expect(answer.match(/same version/g)).toHaveLength(2);
  expect(answer).toContain('order.ts:3');
  expect(answer).toContain('callerc → charge (references, 2×, 2.0 vs 1.0, different version)');
});

it('marks denied, pending, unindexed, legacy and mismatched candidates conservatively', async () => {
  const denied = await renderConsumers(roots, [row], async () => { throw new Error('denied'); });
  expect(denied).toContain('Partial');
  expect(denied).not.toContain('shop');
  for (const variant of [{ available: false }, { definition_path: 'other.ts' }, { symbol_full: 'scip-ts . . . charge().' }]) {
    expect(await renderConsumers(roots, [{ ...row, ...variant }], read)).not.toContain('order.ts');
  }
  const old = await renderConsumers(roots, [{ ...row, version_ref: null }], read);
  expect(old).toContain('version unknown');
  expect(old).not.toContain('callerc');
  expect(await renderConsumers(roots, [], read)).toContain('Coverage unknown');
});

it('withholds receipts from an interrupted consumer publication even when the SHA matches', async () => {
  const { SpannerStore } = await import('../src/db/spanner-store');
  const { RepoRouter } = await import('../src/mcp/repo-router');
  const snapshot = { readTimestamp: { seconds: 200, nanos: 0 } };
  const cg = { readBounds: snapshot, destroy: vi.fn() } as unknown as import('../src/index').CodeGraph;
  const router = new RepoRouter({ backend: 'cloud', instance: 'test', gcpProjectId: 'test-project' },
    { openGraph: async () => cg });
  const db = { close: vi.fn(async () => {}), consumers: vi.fn(async () => [row]) };
  const graph = {
    publicationId: 'ready:prior', pinPublication: vi.fn(async () => {}), close: vi.fn(async () => {}),
    getMetadata: vi.fn(async () => '123'), getNodesByIds: vi.fn(async () => read('', ['a', 'b', 'c'])),
    readBounds: { readTimestamp: { seconds: 199, nanos: 0 } },
  };
  vi.spyOn(RegistryStore, 'open').mockReturnValue(db as unknown as ReturnType<typeof RegistryStore.open>);
  vi.spyOn(SpannerStore, 'open').mockReturnValue(graph as unknown as ReturnType<typeof SpannerStore.open>);
  try {
    await router.open({ repoId: 'sdk', graphDatabase: 'cg-sdk', headSha: 'abc', languages: null, updatedAt: '' });
    const stale = await router.consumers(cg, roots);
    expect(stale).toContain('Partial');
    expect(stale).not.toContain('order.ts');
    expect(graph.getNodesByIds).not.toHaveBeenCalled();
    graph.readBounds = snapshot;
    expect(await router.consumers(cg, roots)).toContain('order.ts');
    expect(db.consumers).toHaveBeenCalledWith('sdk', roots, snapshot);
    expect(graph.close).toHaveBeenCalledTimes(2);
  } finally { router.closeAll(); vi.restoreAllMocks(); }
});

it('does not attribute one database read to two different repo identities or commits', async () => {
  for (const mismatch of [{ head_sha: '456' }, { head_sha: null }, { repo_id: 'another-shop' }]) {
    const probe = vi.fn(read);
    const result = await renderConsumers(roots, [row, { ...row, ...mismatch }], probe);
    expect(probe).not.toHaveBeenCalled();
    expect(result).toContain('Partial');
    expect(result).not.toContain('order.ts');
  }
});

it('isolates malformed detail from valid consumers and flags incomplete evidence', async () => {
  const broken = { ...row, repo_id: 'broken', graph_database: 'cg-broken', sites: '[null]' };
  const result = await renderConsumers(roots, [broken, row], read);
  expect(result).toContain('Partial');
  expect(result).toContain('order.ts:3');
  expect(result).not.toContain('broken');
});

it('repairs mixed versions once after the sites migration, leaving single callers unchanged', async () => {
  let hasSites = false;
  const refs = [
    { symbolFull: symbol, nodeId: 'later', edgeKind: 'calls', occCount: 2, firstLine: 9 },
  ];
  const rows: ConsumerRow[] = [];
  const receipts = new Map<string, string>();
  const store = Object.assign(Object.create(RegistryStore.prototype), {
    ensureRepo: async () => {},
    getRegistryFiles: async () => receipts,
    getExistingSymbolKeys: async () => ({ defKeys: new Map(), refKeys: new Map() }),
    q: async (sql: string) => sql.includes('INFORMATION_SCHEMA') ? (hasSites ? [{}] : []) : rows,
    newGroup: (build: Function) => build({ upsert(table: string, data: ConsumerRow[] | { file_path: string; fingerprint: string }) {
      if (Array.isArray(data)) rows.splice(0, rows.length, ...data);
      else if (table === 'registry_files') receipts.set(data.file_path, data.fingerprint);
    } }),
    batchWrite: async () => {},
  }) as RegistryStore;
  const queries = {
    getAllFiles: () => [{ path: 'order.ts', contentHash: 'abc' }],
    getScipDefsByFile: () => [], getScipExtRefsByFile: () => refs,
  } as unknown as import('../src/db/queries').QueryBuilder;
  const raw = { prepare: () => ({ all: () => [{ path: 'order.ts', scip_doc_hash: String(refs.length) }] }) };
  const push = () => pushRegistry({ store, queries, raw, repoId: 'a', graphDatabase: 'cg-a' });
  expect((await push()).refRows).toBe(1);
  expect(rows[0]).toMatchObject({ version_ref: '1.0', occ_count: 2 });
  expect((await push()).unchanged).toBe(1);

  refs.push({ symbolFull: symbol.replace('1.0', '2.0'), nodeId: 'earlier', edgeKind: 'calls', occCount: 1, firstLine: 3 });
  expect((await push()).refRows).toBe(1);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ first_line: 3, node_id: 'earlier', occ_count: 3, version_ref: null });
  expect(rows[0]).not.toHaveProperty('sites');
  expect((await store.lookupConsumers(symbol, { allowedRepoIds })).consumers)
    .toMatchObject([{ occCount: 3, versionRef: null, versionMatch: 'unknown' }]);

  hasSites = true;
  expect((await push()).refRows).toBe(1);
  expect(rows[0]).toMatchObject({ first_line: 3, node_id: 'earlier', occ_count: 3, version_ref: '.' });
  expect(JSON.parse(rows[0]!.sites!)).toEqual([
    { nodeId: 'later', firstLine: 9, occCount: 2, version: '1.0' },
    { nodeId: 'earlier', firstLine: 3, occCount: 1, version: '2.0' },
  ]);
  expect((await store.lookupConsumers(symbol, { allowedRepoIds })).consumers)
    .toMatchObject([{ occCount: 3, versionRef: null, versionMatch: 'unknown' }]);
  expect((await push()).unchanged).toBe(1);
});
