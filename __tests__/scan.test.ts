/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import CodeGraph from '../src';
import { scanDirectory, scanDirectoryAsync } from '../src/extraction';

let top: string;
beforeEach(() => { top = fs.mkdtempSync(path.join(os.tmpdir(), 'scg-scan-')); });
afterEach(() => { fs.rmSync(top, { recursive: true, force: true }); });

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.org',
  '-c', 'protocol.file.allow=always', ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
const write = (file: string, text = 'export const x = 1;\n') => {
  fs.mkdirSync(path.dirname(path.join(top, file)), { recursive: true });
  fs.writeFileSync(path.join(top, file), text);
};

it('lists a Git work tree with submodules, nested repositories and deleted files alike in both scans', async () => {
  write('lib/inner.ts');
  git(path.join(top, 'lib'), 'init', '-q');
  git(path.join(top, 'lib'), 'add', '-A');
  git(path.join(top, 'lib'), 'commit', '-qm', 'lib');
  const app = path.join(top, 'app');
  for (const f of ['src/é b.ts', 'src/gone.ts', 'out/forced.ts', 'nested/n.ts', 'new.ts']) write(`app/${f}`);
  write('app/.gitignore', 'out/\n*.skip.ts\n');
  git(app, 'init', '-q');
  git(app, 'add', 'src', '.gitignore');
  git(app, 'add', '-f', 'out');
  git(app, 'submodule', 'add', '-q', path.join(top, 'lib'), 'mod');
  git(app, 'commit', '-qm', 'app');
  fs.rmSync(path.join(app, 'src/gone.ts'));
  git(path.join(app, 'nested'), 'init', '-q');
  write('app/src/b.skip.ts');
  const files = await scanDirectoryAsync(app);
  expect([...files].sort()).toEqual(['mod/inner.ts', 'nested/n.ts', 'new.ts', 'src/gone.ts', 'src/é b.ts']);
  expect(files).toEqual(scanDirectory(app));
  // A linked work tree, and a folder below the root of one.
  git(app, 'worktree', 'add', '-q', path.join(top, 'linked'));
  for (const dir of [path.join(top, 'linked'), path.join(app, 'src')]) {
    expect(await scanDirectoryAsync(dir), dir).toEqual(scanDirectory(dir));
  }
});

it('walks links once, and applies each .gitignore below its own folder', async () => {
  for (const f of ['a/x.ts', 'a/gen/y.ts', 'a/deep/gen/z.ts', 'gen/kept.ts', 'a/b.log.ts']) write(f);
  write('a/.gitignore', '/gen\n*.log.ts\n');
  fs.symlinkSync(top, path.join(top, 'a', 'loop'));
  fs.symlinkSync(path.join(top, 'a', 'x.ts'), path.join(top, 'link.ts'));
  fs.symlinkSync(path.join(top, 'missing'), path.join(top, 'broken.ts'));
  expect([...await scanDirectoryAsync(top)].sort()).toEqual(['a/deep/gen/z.ts', 'a/x.ts', 'gen/kept.ts', 'link.ts']);
});

it('reads a touched file once', async () => {
  write('a.ts');
  const graph = await CodeGraph.init(top, { index: true });
  try {
    const file = path.join(top, 'a.ts'), later = new Date(Date.now() - 60_000), stamp = async () => (await graph.getFiles()).map(f => Math.floor(f.modifiedAt));
    fs.utimesSync(file, later, later);
    const now = Math.floor(fs.statSync(file).mtimeMs);
    expect(await stamp()).not.toEqual([now]);
    expect((await graph.sync()).filesModified).toBe(0);
    expect(await stamp()).toEqual([now]);
  } finally {
    graph.close();
  }
});

it('does not trust the time of a file that may still be written', async () => {
  write('a.ts', 'export const aaa = 1;\n');
  const graph = await CodeGraph.init(top, { index: true });
  try {
    const file = path.join(top, 'a.ts'), now = new Date();
    // Two writes of the same length within one tick of the clock.
    fs.utimesSync(file, now, now);
    expect((await graph.sync()).filesModified).toBe(0);
    write('a.ts', 'export const bbb = 1;\n');
    fs.utimesSync(file, now, now);
    expect((await graph.sync()).filesModified).toBe(1);
  } finally {
    graph.close();
  }
});
