/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/** The background helper keeps one graph open across many syncs. Each must read
 * the project's settings again, as a new process would. */

import { execFileSync } from 'child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, expect, it } from 'vitest';
import CodeGraph from '../src/index';

/** Contents by path. Null deletes the file. */
type Files = Record<string, string | null>;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function put(root: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) { rmSync(join(root, path)); continue; }
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function graph(cg: CodeGraph): string[] {
  const db = (cg as unknown as { db: { getDb(): { prepare(sql: string): { all(): Record<string, string>[] } } } }).db.getDb();
  return [
    ...db.prepare('SELECT kind, name, file_path, is_exported FROM nodes').all().map(n => `${n.kind} ${n.name} ${n.file_path}${Number(n.is_exported) ? ' exported' : ''}`),
    ...db.prepare('SELECT e.kind, s.name, t.name AS target, t.file_path FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes t ON t.id = e.target')
      .all().map(e => `${e.name} ${e.kind} ${e.target} ${e.file_path}`),
  ].sort();
}

const ts = (from: string, more = '') => `import { u } from "${from}";\nexport function go(): number { return u()${more}; }\n`;
const paths = (dir: string) => JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@lib/*': [`${dir}/*`] } } });
const app = (more = '') => `const express = require("express");\nconst app = express();\nfunction list(req, res) { res.send("x"); }\napp.get("/users", list);\n${more}`;
const rust = (n: number) => `use liba::thing;\npub fn go() -> i32 { ${n} }\n`;
const cpp = (n: number) => `#include "util.h"\nint go() { return util_fn() + ${n}; }\n`;
const include = (dir: string) => JSON.stringify([{ directory: '', command: `cc -I${dir} -c main.cpp`, file: 'main.cpp' }]);
const cobol = (id: string, tx: string) => `       IDENTIFICATION DIVISION.\n       PROGRAM-ID. ${id}.\n       DATA DIVISION.\n       WORKING-STORAGE SECTION.\n       01  WS-TRANID PIC X(4) VALUE '${tx}'.\n       PROCEDURE DIVISION.\n           STOP RUN.\n`;
const start = (tx: string, n: number) => `       IDENTIFICATION DIVISION.\n       PROGRAM-ID. CALLER.\n       PROCEDURE DIVISION.\n      * v${n}\n           EXEC CICS START TRANSID('${tx}') END-EXEC.\n           STOP RUN.\n`;
const native = '#import <React/RCTBridgeModule.h>\n@implementation Geo\nRCT_EXPORT_MODULE()\nRCT_EXPORT_METHOD(locate:(NSString *)a)\n{\n  NSLog(a);\n}\n@end\n';
const locate = (n: number) => `import { NativeModules } from 'react-native';\nexport function go() { return NativeModules.Geo.locate('${n}'); }\n`;
const erlang = (exports: string, n: number) => `-module(m).\n-export([${exports}]).\ngo() -> help() + ${n}.\nhelp() -> 1.\n`;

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
  ['a renamed Cargo crate', {
    before: { 'Cargo.toml': '[workspace]\nmembers=["crates/*"]\n', 'crates/a/Cargo.toml': '[package]\nname="liba"\n', 'crates/a/src/lib.rs': 'pub fn thing() -> i32 { 1 }\n',
      'crates/b/Cargo.toml': '[package]\nname="libb"\n', 'crates/b/src/lib.rs': 'pub fn thing() -> i32 { 2 }\n', 'src/main.rs': rust(1) },
    warm: { 'src/main.rs': rust(2) },
    after: { 'crates/a/Cargo.toml': '[package]\nname="libb"\n', 'crates/b/Cargo.toml': '[package]\nname="liba"\n', 'src/main.rs': rust(3) },
    expected: 'main.rs imports lib.rs crates/b/src/lib.rs',
  }],
  ['a C++ include directory', {
    before: { 'compile_commands.json': include('inc1'), 'inc1/util.h': 'int util_fn();\n#define A 1\n', 'inc2/util.h': 'int util_fn();\n#define B 1\n', 'main.cpp': cpp(1) },
    warm: { 'main.cpp': cpp(2) },
    after: { 'compile_commands.json': include('inc2'), 'main.cpp': cpp(3) },
    expected: 'main.cpp imports util.h inc2/util.h',
  }],
  ['a new CICS transaction', {
    before: { 'one.cbl': cobol('PONE', 'AB01'), 'caller.cbl': start('AB01', 1) },
    warm: { 'caller.cbl': start('AB01', 2) },
    after: { 'two.cbl': cobol('PTWO', 'CD02'), 'caller.cbl': start('CD02', 3) },
    expected: 'CALLER calls PTWO two.cbl',
  }],
  ['a moved React Native module', {
    before: { 'package.json': '{"dependencies":{"react-native":"1"}}', 'ios/Geo.m': native, 'a.js': locate(1) },
    warm: { 'a.js': locate(2) },
    after: { 'ios/Geo.m': null, 'ios2/Geo.m': native, 'a.js': locate(3) },
    expected: 'go calls locate ios2/Geo.m',
  }],
  ['an Erlang export', {
    before: { 'm.erl': erlang('go/0', 1), 'z.erl': '-module(z).\n' },
    warm: { 'm.erl': erlang('go/0', 2) },
    after: { 'm.erl': erlang('go/0, help/0', 3) },
    expected: 'function help m.erl exported',
  }],
  ['an Erlang module with one function', {
    before: { 'm.erl': '-module(m).\n-export([go/0]).\ngo() -> 1.\n' },
    warm: { 'm.erl': '-module(m).\n-export([go/0]).\ngo() -> 2.\n' },
    after: { 'm.erl': '-module(m).\n-export([go/0]).\ngo() -> 3.\n' },
    expected: 'function go m.erl exported',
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

it('the watcher detects a framework from a file added to a large project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cg-kept-'));
  dirs.push(root);
  put(root, { 'package.json': '{"name":"r"}', ...Object.fromEntries(Array.from({ length: 220 }, (_, i) => [`src/f${i}.ts`, `export const f${i} = ${i};\n`])) });
  const cg = CodeGraph.initSync(root);
  await cg.indexAll();
  put(root, { 'ios/Geo.m': native, 'a.js': locate(1) });
  await cg.sync({ paths: ['a.js', 'ios/Geo.m'] });
  try { expect(graph(cg)).toContain('go calls locate ios/Geo.m'); } finally { cg.close(); }
});

it('a full index and a later sync detect the same frameworks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cg-kept-'));
  dirs.push(root);
  put(root, { 'package.json': '{"name":"r"}', ...Object.fromEntries(Array.from({ length: 220 }, (_, i) => [`src/f${i}.ts`, `export const f${i} = ${i};\n`])) });
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'add', '-A']);
  // Git lists untracked files last, beyond what some detectors read.
  put(root, { 'ios/Geo.m': native, 'a.js': locate(1) });
  const cg = CodeGraph.initSync(root);
  await cg.indexAll();
  try {
    expect(graph(cg)).toContain('go calls locate ios/Geo.m');
    put(root, { 'ios/Geo.m': `${native}// edited\n` });
    await cg.sync();
    expect(graph(cg)).toContain('go calls locate ios/Geo.m');
  } finally { cg.close(); }
});

it('finishes an interrupted sync with the current settings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cg-kept-'));
  dirs.push(root);
  put(root, { 'tsconfig.json': paths('old'), 'old/u.ts': 'export function u(): number { return 1; }\n', 'new/u.ts': 'export function u(): number { return 2; }\n', 'a.ts': ts('@lib/u') });
  const long = CodeGraph.initSync(root);
  await long.indexAll();
  put(root, { 'a.ts': ts('@lib/u', ' + 1') });
  await long.sync();
  put(root, { 'tsconfig.json': paths('new'), 'a.ts': ts('@lib/u', ' + 2') });
  // Another process stores the edited file and dies before resolving it.
  const other = await CodeGraph.open(root);
  (other as unknown as { resolver: { resolveAndPersist(): void } }).resolver.resolveAndPersist = () => { throw new Error('killed'); };
  await expect(other.sync()).rejects.toThrow('killed');
  other.close();
  await long.sync();
  try { expect(graph(long)).toContain('go calls u new/u.ts'); } finally { long.close(); }
});
