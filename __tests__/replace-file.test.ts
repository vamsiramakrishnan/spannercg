/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CodeGraph } from '../src';
import { beginPushManifest } from '../src/db/push-manifest';
import type { QueryBuilder } from '../src/db/queries';
import type { SqliteDatabase } from '../src/db/sqlite-adapter';

let dir: string;
const open: CodeGraph[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cg-replace-')); });
afterEach(() => {
  for (const g of open.splice(0)) g.close();
  rmSync(dir, { recursive: true, force: true });
});

const raw = (g: CodeGraph) => (g as unknown as { db: { getDb(): SqliteDatabase } }).db.getDb();
const write = (root: string, files: Record<string, string>) => {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(root, p, '..'), { recursive: true });
    writeFileSync(join(root, p), text);
  }
};
const index = async (root: string) => {
  const g = await CodeGraph.init(root);
  open.push(g);
  await g.indexAll();
  return g;
};
/** All facts. Within a file, nodes and references keep the order of their declaration. */
const graph = (g: CodeGraph) => {
  const q = (sql: string) => raw(g).prepare(sql).all().map(r => JSON.stringify(Object.values(r)));
  return {
    files: q('SELECT path,content_hash,language,size,node_count,errors FROM files ORDER BY path'),
    nodes: q(`SELECT id,kind,name,qualified_name,file_path,language,start_line,end_line,start_column,end_column,docstring,signature,
      visibility,is_exported,is_async,is_static,is_abstract,decorators,type_parameters,return_type FROM nodes ORDER BY file_path,rowid`),
    edges: q('SELECT source,target,kind,metadata,line,col,provenance FROM edges').sort(),
    refs: q('SELECT from_node_id,reference_name,reference_kind,line,col,file_path,language,status,name_tail FROM unresolved_refs').sort(),
  };
};
const touched = (g: CodeGraph) => {
  const db = raw(g);
  beginPushManifest(db, { target: 't', jobId: 'j' + Math.random(), epoch: 1, targetSha: null, priorSha: null, priorJob: null }).commit!();
  return () => db.prepare('SELECT path FROM push_net ORDER BY path').all().map(r => r.path);
};

const SHAPE = `export class Shape {
  area(): number { return 1; }
  name(): string { return 'shape'; }
}
export function make(): Shape { return new Shape(); }
`;
const USERS = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/u${i}.ts`,
  `import { Shape, make } from './shape';\nexport function use${i}(s: Shape): string { make().area(); return s.name() + s.gone(); }\n`]));

it('touches only the edited file, and keeps its place among the others', async () => {
  write(dir, { 'src/shape.ts': SHAPE, ...USERS });
  const g = await index(dir), changed = touched(g);
  const order = () => raw(g).prepare('SELECT path FROM files ORDER BY rowid').all().map(r => r.path);
  const before = order();
  write(dir, { 'src/shape.ts': SHAPE.replace('return 1;', 'const side = 2; /* square */ return side * side;') });
  await g.sync();
  // Every user calls gone(), which still does not exist. Retrying that changes nothing.
  expect(changed()).toEqual(['src/shape.ts']);
  expect(order()).toEqual(before);

  const after = touched(g);
  write(dir, { 'src/shape.ts': SHAPE.replace("  name()", "  gone(): string { return ''; }\n  name()") });
  await g.sync();
  expect(after()).toHaveLength(13); // Now every user has a new edge.
});

// Pieces that a random edit combines: overloads, equal names in several
// classes, inheritance, fields, re-exports, and lines that only move.
const PIECES: Record<string, string[]> = {
  'src/a.ts': [
    "import { Base } from './b';", "export { helper } from './c';",
    'export class A extends Base {\n  run(): number { return this.size() + 1; }\n}',
    'export class A2 {\n  run(): number { return 2; }\n  size(): number { return 3; }\n}',
    'export function over(x: string): string;\nexport function over(x: number): string;\nexport function over(x: unknown): string { return String(x); }',
    'export const shared = new A2();', '// a comment\n', 'export function make(): A2 { return new A2(); }',
  ],
  'src/b.ts': [
    'export class Base {\n  size(): number { return 0; }\n  twin(): void {}\n}',
    'export class Other {\n  size(): number { return 9; }\n  twin(): void {}\n}',
    "import { over } from './a';", 'export function calls(): string { return over(1) + over("x"); }',
    'export interface Sized { size(): number }', '/** Doc. */', 'export function helper(): number { return 7; }',
  ],
  'src/c.ts': [
    "import { A, shared, make, over } from './a';", "import { Base, Other } from './b';",
    'export function helper(): number { return new A().run() + shared.run(); }',
    'export function typed(o: Other, b: Base): number { o.twin(); return b.size() + o.size(); }',
    'export class C extends A { run(): number { return make().size(); } }',
    'export function late(): string { return over("z") + helper(); }', '\n\n',
  ],
  'lib/d.py': [
    'class Repo:\n    def find(self):\n        return self.load()\n    def load(self):\n        return 1\n',
    'class Cache(Repo):\n    def load(self):\n        return 2\n', 'def build():\n    return Cache()\n',
    'def main():\n    r = Repo()\n    return r.find() + build().load()\n', '# note\n',
  ],
  'lib/e.py': [
    'from d import Repo, build\n', 'def go():\n    repo = Repo()\n    return repo.find()\n', 'def again():\n    return build()\n', '\n',
  ],
};

it.each(Array.from({ length: 16 }, (_, i) => i + 1))('equals a full replacement, whatever changed (seed %i)', async seed => {
  let state = seed * 7919;
  const random = (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % n; };
  const text = (p: string) => PIECES[p]!.filter(() => random(4)).sort(() => random(5) ? 0 : 1).join('\n') + '\n';
  const paths = Object.keys(PIECES);
  const files: Record<string, string> = Object.fromEntries(paths.map(p => [p, text(p)]));
  const live = await Promise.all(['rows', 'whole'].map(async name => {
    write(join(dir, name), files);
    return { root: join(dir, name), g: await index(join(dir, name)) };
  }));
  const queries = (g: CodeGraph) => (g as unknown as { queries: QueryBuilder }).queries;
  const replace = vi.spyOn(queries(live[0]!.g), 'replaceFileBundle');
  queries(live[1]!.g).replaceFileBundle = () => false;
  for (let step = 0; step < 12; step++) {
    for (let k = 1 + random(2); k > 0; k--) {
      const p = paths[random(paths.length)]!;
      if (files[p] !== undefined && !random(6)) {
        for (const { root } of live) rmSync(join(root, p), { force: true });
        delete files[p];
      } else if (random(3)) files[p] = text(p);
      else files[p] = (random(2) ? '\n' : '') + (files[p] ?? text(p)).replace(/return (\d)/, (_, d) => `return ${d}${d}`);
    }
    for (const { root, g } of live) {
      write(root, files);
      await g.sync();
    }
    expect(graph(live[0]!.g), `step ${step}: ${JSON.stringify(files)}`).toEqual(graph(live[1]!.g));
  }
  expect(replace.mock.results.some(r => r.value === true)).toBe(true);
}, 60_000);
