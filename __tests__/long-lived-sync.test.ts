/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/** The background helper keeps one graph open across many syncs. Each must read
 * the project's settings again, as a new process would. */

import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, expect, it } from 'vitest';
import CodeGraph from '../src/index';

type Files = Record<string, string>;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function put(root: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function graph(cg: CodeGraph): string[] {
  const db = (cg as unknown as { db: { getDb(): { prepare(sql: string): { all(): Record<string, string>[] } } } }).db.getDb();
  return [
    ...db.prepare('SELECT kind, name, file_path FROM nodes').all().map(n => `${n.kind} ${n.name} ${n.file_path}`),
    ...db.prepare('SELECT e.kind, s.name, t.name AS target, t.file_path FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes t ON t.id = e.target')
      .all().map(e => `${e.name} ${e.kind} ${e.target} ${e.file_path}`),
  ].sort();
}

const ts = (from: string, more = '') => `import { u } from "${from}";\nexport function go(): number { return u()${more}; }\n`;
const paths = (dir: string) => JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@lib/*': [`${dir}/*`] } } });
const app = (more = '') => `const express = require("express");\nconst app = express();\nfunction list(req, res) { res.send("x"); }\napp.get("/users", list);\n${more}`;

it.each<[string, { before: Files; warm: Files; after: Files; expected: string }]>([
  ['a tsconfig path alias', {
    before: { 'tsconfig.json': paths('old'), 'old/u.ts': 'export function u(): number { return 1; }\n', 'new/u.ts': 'export function u(): number { return 2; }\n', 'a.ts': ts('@lib/u') },
    warm: { 'a.ts': ts('@lib/u', ' + 1') },
    after: { 'tsconfig.json': paths('new'), 'a.ts': ts('@lib/u', ' + 2') },
    expected: 'go calls u new/u.ts',
  }],
  ['a workspace package', {
    before: { 'package.json': '{"name":"r","workspaces":["p/*"]}', 'p/x/package.json': '{"name":"@w/lib"}', 'p/x/index.ts': 'export function u(): number { return 1; }\n',
      'p/y/package.json': '{"name":"@w/other"}', 'p/y/index.ts': 'export function u(): number { return 2; }\n', 'a.ts': ts('@w/lib') },
    warm: { 'a.ts': ts('@w/lib', ' + 1') },
    after: { 'p/x/package.json': '{"name":"@w/other"}', 'p/y/package.json': '{"name":"@w/lib"}', 'a.ts': ts('@w/lib', ' + 2') },
    expected: 'go calls u p/y/index.ts',
  }],
  ['the Go module path', {
    before: { 'go.mod': 'module ex.org/a\n', 'x/u.go': 'package x\nfunc U() int { return 1 }\n', 'y/x/u.go': 'package x\nfunc U() int { return 2 }\n',
      'main.go': 'package main\nimport "ex.org/a/x"\nfunc main() { x.U() }\n' },
    warm: { 'main.go': 'package main\nimport "ex.org/a/x"\nfunc main() { x.U(); x.U() }\n' },
    after: { 'go.mod': 'module ex.org/b\n', 'main.go': 'package main\nimport "ex.org/b/y/x"\nfunc main() { x.U() }\n' },
    expected: 'main calls U y/x/u.go',
  }],
  ['a framework that was added', {
    before: { 'package.json': '{"name":"r"}', 'app.js': 'function list() {}\n' },
    warm: { 'app.js': 'function list() { return 1; }\n' },
    after: { 'package.json': '{"name":"r","dependencies":{"express":"4"}}', 'app.js': app() },
    expected: 'route GET /users app.js',
  }],
])('a long-lived sync follows %s', async (_, { before, warm, after, expected }) => {
  const kept = mkdtempSync(join(tmpdir(), 'cg-kept-')), fresh = mkdtempSync(join(tmpdir(), 'cg-fresh-'));
  dirs.push(kept, fresh);
  put(kept, before);
  const first = CodeGraph.initSync(kept);
  await first.indexAll();
  first.close();
  cpSync(kept, fresh, { recursive: true });

  const long = await CodeGraph.open(kept);
  put(kept, warm);
  await long.sync();
  put(kept, after);
  await long.sync();
  const own = await CodeGraph.open(fresh);
  put(fresh, after);
  await own.sync();
  try {
    expect(graph(own)).toContain(expected);
    expect(graph(long)).toEqual(graph(own));
  } finally { long.close(); own.close(); }
});
