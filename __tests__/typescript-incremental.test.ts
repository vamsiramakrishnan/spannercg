/**
 * Copyright 2026 Google LLC
 * Use of this source code is governed by the MIT license in LICENSE.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { TypeScriptCalls } from '../src/resolution/typescript';
import { firstDifference } from '../src/resolution/function-reuse';
import type { ResolutionContext } from '../src/resolution/types';

beforeEach(() => { vi.stubEnv('SPANNERCG_TS_REUSE', '1'); vi.stubEnv('SPANNERCG_FUNCTIONS', '1'); });
afterEach(() => vi.unstubAllEnvs());

type Files = Record<string, string>;
function open(files: Files, previous?: TypeScriptCalls, changed: string[] = []) {
  const all = { 'tsconfig.json': '{"compilerOptions":{"noLib":true}}', ...files };
  const context = {
    getProjectRoot: () => '/virtual', getAllFiles: () => Object.keys(files), getNodesInFile: () => [],
  } as unknown as ResolutionContext;
  return new TypeScriptCalls(context, { source: {
    readFile: f => all[f], fileExists: f => Object.hasOwn(all, f), directoryExists: d => !d,
  } }, [], previous, changed);
}
const program = (v: TypeScriptCalls) => (v as unknown as { program: ts.Program }).program;

/** Every fact a consumer reads from a tree: shape, positions, links, errors. */
function shape(file: ts.SourceFile) {
  const rows: unknown[] = [];
  const visit = (n: ts.Node, parent?: ts.Node) => {
    rows.push([n.kind, n.pos, n.end, n.getStart(file), ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? n.text : 0,
      parent ? n.parent === parent : true]);
    ts.forEachChild(n, c => visit(c, n));
  };
  visit(file);
  return { rows, text: file.text, lines: [...file.getLineStarts()], format: file.impliedNodeFormat,
    module: ts.isExternalModule(file), errors: (file as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length };
}

let seed = 7;
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

it('builds the same trees as complete parses through chains of random edits', () => {
  const pieces = ['', ' ', '\n', '\n\n', '}', '{', '(', ')', ';', '`', '${', "'", '/*', '*/', '//', '<T>', '=>', ' as x', '?.', 'async ',
    'function g(): void { f(); }\n', "import { q } from './b';\n", 'export default 1;\n', 'x = a < b > (c);', '@d class K {}\n', '/** @type {x} */'];
  let files: Files = {
    'a.ts': "import { b } from './b';\nexport function f<T>(x: T) { return b(`t${x}`); }\n" +
      readFileSync('src/extraction/function-cuts.ts', 'utf8'),
    'b.ts': 'export const b = (s: string) => s;\nexport const q = 1;\n',
    'c.tsx': "import { q } from './b';\nexport const C = () => <a href={q}>text {q > 1 ? <b/> : null}</a>;\n",
  };
  const first = files;
  let view = open(files), incremental = 0;
  for (let step = 0; step < 250; step++) {
    const changed = Object.keys(files).filter(() => random(3) === 0);
    if (!changed.length) changed.push('a.ts');
    const saved = files;
    files = { ...files };
    for (const p of changed) {
      const text = files[p]!, size = random(4) ? random(12) : 0;
      let at = random(text.length + 1);
      if (random(3)) {
        // Usually stay valid. A line start accepts any of these.
        at = text.indexOf('\n', at) + 1;
        files[p] = text.slice(0, at) + ['\n', '  ', '// note\n', '/* a\n b */ '][random(4)] + text.slice(at);
        continue;
      }
      files[p] = text.slice(0, at) + pieces[random(pieces.length)] + text.slice(at + size);
    }
    const prior = new Set(changed.flatMap(p => [...program(view).getSourceFile('/virtual/' + p)!.statements]));
    const next = open(files, view, changed), clean = open(files);
    for (const p of Object.keys(files)) {
      expect(shape(program(next).getSourceFile('/virtual/' + p)!), `${step} ${p}`)
        .toEqual(shape(program(clean).getSourceFile('/virtual/' + p)!));
    }
    expect([...next.importPairs()].sort()).toEqual([...clean.importPairs()].sort());
    expect(next.ambientKey()).toBe(clean.ambientKey());
    if (changed.some(p => program(next).getSourceFile('/virtual/' + p)!.statements.some(s => prior.has(s)))) incremental++;
    // Mostly continue from valid programs, as real revisions do.
    if (random(4) && program(clean).getSyntacticDiagnostics().length) { files = saved; view = open(files); }
    else view = next;
    if (step % 25 === 24) { files = first; view = open(files); }
  }
  expect(incremental).toBeGreaterThan(100);
}, 60_000);

it('does not reuse a program whose nodes have already moved', () => {
  const at = (n: number) => ({ 'a.ts': `export const before = 1;\nexport function f() { return ${n}; }\nexport const after = f();\n` });
  const first = open(at(1));
  const tree = (v: TypeScriptCalls) => shape(program(v).getSourceFile('/virtual/a.ts')!);
  for (const n of [22, 333, 4444]) expect(tree(open(at(n), first, ['a.ts']))).toEqual(tree(open(at(n))));
});

it('starts again from complete parses if the compiler options change', () => {
  const files = (n: number, target: string) => ({ 'tsconfig.json': JSON.stringify({ compilerOptions: { noLib: true, target } }),
    'a.ts': `export const before = 1;\nexport const value = ${n};\nexport const after = 1;\n` });
  const statements = (v: TypeScriptCalls) => [...program(v).getSourceFile('/virtual/a.ts')!.statements];
  for (const [target, reused] of [['es2020', true], ['es5', false]] as const) {
    const first = open(files(1, 'es2020')), prior = new Set(statements(first));
    expect(statements(open(files(2, target), first, ['a.ts'])).some(n => prior.has(n))).toBe(reused);
  }
});

it('finds the first difference across every slice size', () => {
  for (const n of [0, 1, 15, 63, 64, 4095, 4096, 65_535, 65_536, 200_001]) {
    const a = 'x'.repeat(n);
    expect(firstDifference(a, a)).toBe(n);
    expect(firstDifference(a, a + 'y')).toBe(n);
    expect(firstDifference(a + 'yz', a + 'zz')).toBe(n);
  }
});
