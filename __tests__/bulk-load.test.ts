/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync as Sqlite } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CodeGraph } from '../src';
import { DatabaseConnection } from '../src/db';
import { EDGE_CELLS, edgeKey, QueryBuilder } from '../src/db/queries';
import { ReferenceResolver } from '../src/resolution';
import { ResolverPool } from '../src/resolution/resolver-pool';
import type { Node } from '../src/types';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
let dir: string, db: DatabaseConnection;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cg-bulk-'));
  db = DatabaseConnection.initialize(join(dir, 'graph.db'));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const node = (id: string, startLine: number): Node => ({ id, kind: 'method', name: 'run', qualifiedName: `A.${id}`, filePath: 'A.java',
  language: 'java', startLine, endLine: startLine, startColumn: 0, endColumn: 1, updatedAt: 1 });

it('writes a symbol that a file declares twice once', () => {
  // Two declarations on one line share an id, and the last one counts. Replacing
  // the first in the database would scan every edge, without an index in a bulk load.
  const raw = db.getDb(), nodes = [node('a', 1), node('b', 2), node('a', 3), node('c', 4), node('b', 5)];
  raw.exec(`PRAGMA recursive_triggers=ON; CREATE TEMP TABLE replaced(id);
    CREATE TEMP TRIGGER seen AFTER DELETE ON nodes BEGIN INSERT INTO replaced VALUES(OLD.id); END;`);
  const rows = () => raw.prepare('SELECT id,start_line AS line FROM nodes ORDER BY rowid').all().map(r => `${r.id}${r.line}`);
  new QueryBuilder(raw).insertNodes(nodes);
  expect(rows()).toEqual(['a3', 'c4', 'b5']);
  expect(raw.prepare('SELECT count(*) AS n FROM replaced').get()).toEqual({ n: 0 });
  // The same as one at a time.
  raw.exec('DELETE FROM nodes');
  const one = new QueryBuilder(raw);
  for (const n of nodes) one.insertNode(n);
  expect(rows()).toEqual(['a3', 'c4', 'b5']);
});

const indexes = () => db.getDb().prepare("SELECT name FROM sqlite_master WHERE type='index' ORDER BY name").all().map(r => r.name);
const edges = () => db.getDb().prepare('SELECT source,target,line,metadata FROM edges ORDER BY id').all().map(r => Object.values(r).join(' '));
const cells = (...rows: [string, string, number | null, string][]) =>
  rows.flatMap(([source, target, line, metadata]) => [source, target, 'calls', metadata, line, line, null]);

it.each(['closed', 'killed'])('keeps the first of equal edges when a bulk load is %s', async (end) => {
  const before = indexes(), queries = new QueryBuilder(db.getDb());
  db.beginBulkParseLoad();
  queries.insertNodes([node('a', 1), node('b', 2)]);
  const rows = cells(['a', 'b', 1, 'first'], ['a', 'b', 1, 'second'], ['a', 'b', 2, 'other'], ['b', 'a', null, 'first'], ['b', 'a', null, 'second']);
  expect(rows.length).toBe(5 * EDGE_CELLS);
  queries.insertEdgeCells([rows.slice(0, EDGE_CELLS), rows.slice(EDGE_CELLS)]);
  expect(edges()).toHaveLength(5); // no index to refuse one
  if (end === 'closed') {
    await db.endBulkParseLoad();
    await db.endBulkLoad();
  } else {
    db.close();
    db = DatabaseConnection.open(join(dir, 'graph.db'));
  }
  expect(edges()).toEqual(['a b 1 first', 'a b 2 other', 'b a  first']);
  expect(indexes()).toEqual(before);
  new QueryBuilder(db.getDb()).insertEdgeCells([cells(['a', 'b', 1, 'third'])]);
  expect(edges()).toHaveLength(3);
});

it('finds supertypes by index during a bulk load', () => {
  db.beginBulkEdgeLoad();
  const raw = db.getDb(), prepare = raw.prepare.bind(raw);
  let sql = '';
  raw.prepare = (text, options) => { sql = text; return prepare(text, options); };
  new QueryBuilder(raw).getSupertypeNames('a');
  expect(prepare(`EXPLAIN QUERY PLAN ${sql}`).all('a').map(r => r.detail).join('\n')).toContain('USING INDEX bulk_supertypes');
});

it('tells edges between files with spaces in their names apart', () => {
  expect(edgeKey('file:a.js', 'file:b.js file:c.js', 'imports', 1, 0)).not.toBe(edgeKey('file:a.js file:b.js', 'file:c.js', 'imports', 1, 0));
});

/** Index a project of `calls` calls; returns what the database holds then. */
async function index(calls: number) {
  const project = mkdtempSync(join(dir, 'project-'));
  writeFileSync(join(project, 'a.js'), `function one() {}\nfunction two() {\n${'  missing();\n'.repeat(calls)}}\n`);
  const graph = await CodeGraph.init(project, { index: false });
  try {
    const result = await graph.indexAll();
    const raw = new DatabaseSync(join(project, '.spannercg', 'spannercg.db'), { readOnly: true });
    const names = (sql: string) => raw.prepare(sql).all().map(r => Object.values(r).join(' '));
    try {
      return {
        result,
        synthesized: names("SELECT metadata FROM edges WHERE metadata LIKE '%stand-in%'"),
        schema: names("SELECT name FROM sqlite_master WHERE type IN ('index','trigger') ORDER BY name"),
        found: names("SELECT name FROM nodes_fts WHERE nodes_fts MATCH 'two'"),
      };
    } finally { raw.close(); }
  } finally { graph.close(); }
}
const schema = () => db.getDb().prepare("SELECT name FROM sqlite_master WHERE type IN ('index','trigger') ORDER BY name").all().map(r => r.name);

/** Resolver threads that start late, as they do for slow references, and read until the passes are done. */
function lateReaders() {
  const start = Date.now(), now = Date.now.bind(Date), modes: unknown[] = [];
  vi.spyOn(Date, 'now').mockImplementation(() => start + (now() - start) * 1000);
  vi.spyOn(ResolverPool, 'worthParallel').mockReturnValue(false);
  vi.spyOn(ResolverPool, 'tryCreate').mockImplementation((path) => {
    let reader: Sqlite, edge: object | null = null;
    return {
      ready: async () => {
        reader = new DatabaseSync(path, { readOnly: true });
        modes.push(reader.prepare('PRAGMA journal_mode').get()!.journal_mode);
      },
      recycleWorkers: async () => {},
      runSynthPass: async () => {
        if (edge) return { edges: [], ms: 0 };
        const rows = reader.prepare("SELECT id FROM nodes WHERE kind='function' ORDER BY name").iterate();
        const source = rows.next().value!.id;
        edge = { source, target: reader.prepare("SELECT id FROM nodes WHERE name='two'").get()!.id, kind: 'calls', metadata: { synthesizedBy: 'stand-in' } };
        await new Promise(resolve => setTimeout(resolve, 50)); // the cursor stays open
        rows.return!();
        return { edges: [edge], ms: 0 };
      },
      destroy: async () => reader?.close(),
    } as unknown as ResolverPool;
  });
  return modes;
}

it('lets resolver threads that start late read beside the writer', async () => {
  const modes = lateReaders();
  const { result, synthesized, schema: after, found } = await index(12_000);
  expect(modes).toEqual(['wal']);
  expect(result.success).toBe(true);
  expect(synthesized).toHaveLength(1);
  expect(after).toEqual(schema());
  expect(found).toEqual(['two']);
});

it('keeps synthesized edges when an index cannot be built beside the passes', async () => {
  lateReaders();
  vi.spyOn(DatabaseConnection.prototype, 'endBulkNodeLoad').mockImplementationOnce(() => { throw new Error('database is locked'); });
  const { synthesized, schema: after, found } = await index(12_000);
  expect(synthesized).toHaveLength(1);
  expect(after).toEqual(schema());
  expect(found).toEqual(['two']);
});

it('restores the schema when resolution never runs', async () => {
  expect((await index(0)).schema).toEqual(schema());
  vi.spyOn(ReferenceResolver.prototype, 'runPostExtract').mockImplementationOnce(() => { throw new Error('stop'); });
  const project = mkdtempSync(join(dir, 'failed-'));
  writeFileSync(join(project, 'a.js'), 'function one() { two(); }\n');
  const graph = await CodeGraph.init(project, { index: false });
  await expect(graph.indexAll()).rejects.toThrow('stop');
  const raw = new DatabaseSync(join(project, '.spannercg', 'spannercg.db'), { readOnly: true });
  const names = raw.prepare("SELECT name FROM sqlite_master WHERE type IN ('index','trigger') ORDER BY name").all().map(r => r.name);
  raw.close();
  graph.close();
  expect(names).toEqual(schema());
});

it.each(['in memory', 'in WAL'])('can index and sync again after the indexes could not be rebuilt %s', async (journal) => {
  if (journal === 'in WAL') lateReaders();
  const project = mkdtempSync(join(dir, 'full-'));
  const write = (name: string) => writeFileSync(join(project, 'a.js'), `function ${name}() {\n${'  missing();\n'.repeat(12_000)}}\n`);
  write('one');
  const graph = await CodeGraph.init(project, { index: false });
  const raw = (graph as unknown as { db: DatabaseConnection }).db;
  const settings = () => [raw.getJournalMode(), raw.getWalAutocheckpoint(), new QueryBuilder(raw.getDb()).getNodeAndEdgeCount().nodes > 0,
    Object.values(raw.getDb().prepare('PRAGMA synchronous').get() as object)[0]];
  const full = vi.spyOn(DatabaseConnection.prototype, 'endBulkLoad').mockRejectedValue(new Error('database or disk is full'))
    .mockResolvedValueOnce(); // before the run, when nothing is open
  try {
    await expect(graph.indexAll()).rejects.toThrow('database or disk is full');
    full.mockRestore();
    expect(settings()).toEqual(['wal', 1000, true, 1]);
    write('another');
    const sql = "SELECT name FROM sqlite_master WHERE type IN ('index','trigger')";
    expect(await graph.sync()).toMatchObject({ filesModified: 1 });
    expect(raw.getDb().prepare(sql).all().map(r => r.name)).toEqual(expect.arrayContaining(schema()));
    expect(raw.getDb().prepare("SELECT name FROM nodes_fts WHERE nodes_fts MATCH 'another'").all()).toHaveLength(1);
    expect((await graph.indexAll()).success).toBe(true);
    expect(raw.getDb().prepare("SELECT name FROM sqlite_master WHERE type IN ('index','trigger') ORDER BY name").all().map(r => r.name))
      .toEqual(expect.arrayContaining(schema())); // sync adds one of its own
  } finally { graph.close(); }
});

it('records no edge to a target that is not in the graph', async () => {
  const project = mkdtempSync(join(dir, 'gone-'));
  const queries = new QueryBuilder(db.getDb());
  queries.insertNodes([node('a', 1), node('b', 2)]);
  const original = { fromNodeId: 'a', referenceName: 'run', referenceKind: 'calls', line: 1, column: 0, filePath: 'A.java', language: 'java' };
  const resolver = new ReferenceResolver(project, queries) as unknown as { settle(...args: unknown[]): { edges: unknown[]; resolved: number[] } };
  const found = (targetNodeId: string, rowId: number) => ({ original: { ...original, rowId }, targetNodeId, confidence: 1, resolvedBy: 'framework' });
  const out = resolver.settle([found('gone', 1), found('b', 2)], [], { byMethod: {}, deferredChain: [], deferredThisMember: [] });
  expect(out.resolved).toEqual([1, 2]);
  expect([out.edges.length, out.edges[1]]).toEqual([EDGE_CELLS, 'b']);
});

it('reads by the same indexes after a re-index as after opening the database', async () => {
  vi.stubEnv('SPANNERCG_PARALLEL_RESOLVE_MIN', '0');
  const project = mkdtempSync(join(dir, 'plans-'));
  const write = (end: string) => writeFileSync(join(project, 'a.js'), `function one() {\n${Array.from({ length: 3000 }, (_, i) => `  missing${i}();\n`).join('')}}\n${end}`);
  const plans = (graph: CodeGraph) => {
    const raw = (graph as unknown as { db: DatabaseConnection }).db.getDb(), prepare = raw.prepare.bind(raw), seen: string[] = [];
    const spy = vi.spyOn(raw, 'prepare').mockImplementation((sql, options) => { seen.push(sql); return prepare(sql, options); });
    const queries = new QueryBuilder(raw);
    queries.getUnresolvedReferencesByFiles(['a.js']);
    queries.getRetryableFailedReferences(['missing1', 'missing2']);
    spy.mockRestore();
    return seen.filter(sql => sql.startsWith('SELECT')).map(sql =>
      prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...sql.match(/\?/g)!.map(() => 'a')).map(r => r.detail).join());
  };
  write('');
  let graph = await CodeGraph.init(project, { index: false });
  await graph.indexAll();
  write('// again\n');
  await graph.indexAll();
  const after = plans(graph);
  graph.close();
  graph = await CodeGraph.open(project);
  expect(after).toEqual(plans(graph));
  expect(after.join()).toContain('idx_unresolved_failed_tail');
  graph.close();
});

const contents = (graph: CodeGraph) => (graph as unknown as { db: DatabaseConnection }).db.getDb()
  .prepare("SELECT name FROM sqlite_master WHERE type IN ('index','trigger')").all().map(r => r.name);

it.each(['indexFiles', 'indexAll'] as const)('finishes an interrupted rebuild before %s writes', async (next) => {
  const project = mkdtempSync(join(dir, 'next-')), write = (name: string) => writeFileSync(join(project, 'a.js'), `function ${name}() { missing(); }\n`);
  write('one');
  const graph = await CodeGraph.init(project, { index: false });
  try {
    const full = vi.spyOn(DatabaseConnection.prototype, 'endBulkLoad').mockRejectedValue(new Error('database or disk is full')).mockResolvedValueOnce();
    await expect(graph.indexAll()).rejects.toThrow('database or disk is full');
    full.mockRestore();
    expect(contents(graph)).not.toEqual(expect.arrayContaining(schema()));
    write('another');
    const indexes = schema().filter(name => String(name).startsWith('idx_'));
    let scanning: unknown[] = indexes; // indexFiles reports no scan
    if (next === 'indexFiles') await graph.indexFiles(['a.js']);
    else await graph.indexAll({ onProgress: ({ phase }) => { if (phase === 'scanning') scanning = contents(graph); } });
    expect(scanning).toEqual(expect.arrayContaining(indexes));
    expect(contents(graph)).toEqual(expect.arrayContaining(schema()));
  } finally { graph.close(); }
});

it('rebuilds the node indexes after their first rebuild failed', async () => {
  const project = mkdtempSync(join(dir, 'parse-'));
  writeFileSync(join(project, 'a.js'), 'function one() { missing(); }\n');
  const graph = await CodeGraph.init(project, { index: false });
  try {
    vi.spyOn(DatabaseConnection.prototype, 'endBulkParseLoad').mockRejectedValueOnce(new Error('database or disk is full'));
    await expect(graph.indexAll()).rejects.toThrow('database or disk is full');
    expect(contents(graph)).toEqual(expect.arrayContaining(schema()));
  } finally { graph.close(); }
});
