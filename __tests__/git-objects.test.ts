/**
 * Copyright 2026 Google LLC
 * Use of this source code is governed by the MIT license in LICENSE.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitObjects } from '../src/git-objects';
import { GitSource } from '../src/git-source';

let base: string, root: string;
const run = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=t@example.org', ...args], { maxBuffer: 64 << 20 });
const git = (...args: string[]) => run(root, ...args).toString().trim();
const write = (p: string, s: string | Buffer) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), s); };
const commit = () => { git('add', '--all'); git('commit', '-qm', 'test', '--allow-empty'); return git('rev-parse', 'HEAD'); };
const lines = (n: number, edit = -1) => Array.from({ length: n }, (_, i) => `line ${i} ${i === edit ? 'edited' : i * 7919}`).join('\n');

/** The commands this reader stands in for. */
function expected(cwd: string, a: string, b: string) {
  const rows = run(cwd, 'diff-tree', '--no-renames', '--no-abbrev', '--raw', '-r', '-z', a, b).toString().split('\0');
  return Array.from({ length: rows.length >> 1 }, (_, i) => {
    const [before, after, from, to] = rows[2 * i]!.slice(1).split(' ');
    return { path: rows[2 * i + 1]!, before, after, from, to };
  });
}

function agrees(cwd: string, commits: string[]) {
  const objects = GitObjects.at(cwd)!;
  const ids = new Set<string>();
  for (const a of commits) for (const b of commits) {
    const want = expected(cwd, a, b);
    expect(objects.diff(a, b)).toEqual(want);
    for (const c of want) if (c.after!.startsWith('100')) ids.add(c.to!);
    const status = spawnSync('git', ['-C', cwd, 'merge-base', '--is-ancestor', a, b]).status;
    expect(objects.isAncestor(a, b), `${a} ${b}`).toBe(status === 0 ? true : undefined);
  }
  const list = [...ids];
  expect(list.length).toBeGreaterThan(0);
  objects.blobs(list).forEach((data, i) => expect(data.equals(run(cwd, 'cat-file', 'blob', list[i]!))).toBe(true));
}

function history() {
  write('big.txt', lines(20_000));
  write('dir/a.ts', 'export const a = 1\n');
  write('dir.txt', 'sorts between a file and a tree of the same name');
  write('swap', 'a file');
  write('empty', '');
  write('noise.bin', Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * i * 31 + (i >> 3)) & 255)));
  write('naïve ünï.ts', 'export {}');
  symlinkSync('dir/a.ts', join(root, 'link'));
  const a = commit();
  write('big.txt', lines(20_000, 9000));
  rmSync(join(root, 'swap')); write('swap/inner.ts', 'now a tree'); write('swap.txt', 'neighbour');
  chmodSync(join(root, 'dir/a.ts'), 0o755);
  const b = commit();
  write('big.txt', lines(20_001, 12_000));
  rmSync(join(root, 'link')); write('link', 'now a file');
  rmSync(join(root, 'empty'));
  git('add', '--all');
  git('update-index', '--add', '--cacheinfo', `160000,${a},module`);
  git('commit', '-qm', 'gitlink');
  const c = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'side', a);
  write('side.ts', 'export const side = 1');
  const d = commit();
  git('merge', '-q', '--no-edit', b);
  return [a, b, c, d, git('rev-parse', 'HEAD')];
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'cg-objects-')));
  root = join(base, 'repo');
  mkdirSync(root);
  git('init', '-q');
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

describe('GitObjects', () => {
  it.each([
    ['loose', () => {}],
    ['offset deltas', () => git('-c', 'repack.useDeltaBaseOffset=true', 'repack', '-qadf', '--depth=50')],
    ['reference deltas', () => git('-c', 'repack.useDeltaBaseOffset=false', 'repack', '-qadf', '--depth=50')],
    ['64-bit offsets', () => {
      git('repack', '-qad');
      const dir = join(root, '.git/objects/pack'), idx = join(dir, readdirSync(dir).find(f => f.endsWith('.idx'))!);
      const size = statSync(idx).size;
      rmSync(idx);
      // Every offset past 64 bytes goes to the wide table.
      git('index-pack', '--index-version=2,0x40', '-o', idx, idx.replace(/idx$/, 'pack'));
      expect(statSync(idx).size).toBeGreaterThan(size);
    }],
  ])('matches Git for %s', (_name, pack) => {
    const commits = history();
    pack();
    agrees(root, commits);
  });

  it('reads deltas, not only whole pack entries', () => {
    history();
    git('repack', '-qadf', '--depth=50');
    const file = readdirSync(join(root, '.git/objects/pack')).find(f => f.endsWith('.idx'))!;
    expect(git('verify-pack', '-v', join(root, '.git/objects/pack', file))).toMatch(/chain length = 1/);
  });

  it('matches Git through alternates and linked worktrees', () => {
    const commits = history();
    const clone = join(base, 'clone'), tree = join(base, 'worktree');
    run(base, 'clone', '-q', '--shared', root, clone);
    git('worktree', 'add', '-q', '--detach', tree, commits[1]!);
    agrees(clone, commits);
    agrees(tree, commits);
  });

  it('names the commit checked out like Git, or leaves it to Git', () => {
    const saved = Object.keys(process.env).filter(k => k.startsWith('GIT_')).map(k => [k, process.env[k]!] as const);
    for (const [k] of saved) delete process.env[k];
    try {
      const agrees = (cwd: string) => expect(GitObjects.head(cwd), cwd).toBe(run(cwd, 'rev-parse', 'HEAD').toString().trim());
      expect(GitObjects.head(root)).toBeUndefined(); // no commit yet
      const commits = history();
      agrees(root);
      git('checkout', '-q', '-b', 'team/some.name-1'); commit(); agrees(root);
      git('pack-refs', '--all'); agrees(root);
      git('checkout', '-q', 'side'); agrees(root);
      commit(); agrees(root); // loose over packed
      const tree = join(root, 'linked');
      git('worktree', 'add', '-q', '-b', 'other', tree, commits[1]!); agrees(tree); agrees(root);
      git('checkout', '-q', '--detach', commits[0]!); agrees(root);
      expect(GitObjects.head(join(root, 'nowhere'))).toBeUndefined();
      // Git refuses these, or looks for a repository further up.
      const inner = join(root, 'inner'), config = join(root, '.git/config'), valid = readFileSync(config, 'utf8');
      mkdirSync(join(inner, '.git/refs/heads'), { recursive: true });
      writeFileSync(join(inner, '.git/HEAD'), 'ref: refs/heads/z\n');
      writeFileSync(join(inner, '.git/refs/heads/z'), '1'.repeat(40) + '\n');
      expect(GitObjects.head(inner)).toBeUndefined();
      for (const bad of ['[core\nbroken', '[core]\n\trepositoryformatversion = 99\n', '[extensions]\n\tnew = 1\n']) {
        writeFileSync(config, valid + bad);
        expect(GitObjects.head(root), bad).toBeUndefined();
      }
      writeFileSync(config, valid);
      agrees(root);
      process.env.GIT_EDITOR = 'true'; expect(GitObjects.head(root)).toBe(commits[0]); delete process.env.GIT_EDITOR;
      process.env.GIT_DIR = join(root, '.git');
      expect(GitObjects.head(root)).toBeUndefined();
    } finally {
      delete process.env.GIT_DIR;
      for (const [k, v] of saved) process.env[k] = v;
    }
  });

  it('respects the boundary of a shallow clone', () => {
    // A boundary commit still records its parent. When that parent happens to
    // exist locally, reading it would report ancestry which Git denies.
    write('f', '1'); const a = commit();
    write('f', '2'); const b = commit();
    write('f', '3'); const c = commit();
    writeFileSync(join(root, '.git/shallow'), b + '\n');
    agrees(root, [a, b, c]);
  });

  it('leaves replaced and grafted ancestry to Git wherever it is recorded', () => {
    write('f', '1'); const a = commit();
    write('f', '2'); const b = commit();
    const plain = () => GitObjects.at(root)?.isAncestor(a, b);
    const denied = () => {
      expect(spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', a, b]).status).toBe(1);
      expect(plain()).toBeUndefined();
    };
    expect(plain()).toBe(true);
    git('replace', '--graft', b);
    denied();
    git('pack-refs', '--all');
    rmSync(join(root, '.git/refs/replace'), { recursive: true, force: true }); // as in a fresh clone
    denied();
    git('replace', '-d', b);
    rmSync(join(root, '.git/refs/replace'), { recursive: true, force: true });
    expect(plain()).toBe(true);
    const grafts = join(base, 'grafts');
    writeFileSync(grafts, b + '\n');
    vi.stubEnv('GIT_GRAFT_FILE', grafts);
    denied();
    vi.unstubAllEnvs();
    // Reftable keeps every ref, including replacements, out of these files.
    mkdirSync(join(root, '.git/reftable'));
    expect(plain()).toBeUndefined();
  });

  it('keeps unusual names and reports historic modes as Git does', () => {
    write('\ufeffa.ts', '1'); write('a.ts', '1'); const a = commit();
    write('\ufeffa.ts', '2'); const b = commit();
    expect(GitObjects.at(root)!.diff(a, b).map(c => c.path)).toEqual(['\ufeffa.ts']);
    const tree = Buffer.concat([Buffer.from('100664 a.ts\0'), Buffer.from(git('rev-parse', 'HEAD:a.ts'), 'hex')]);
    const id = execFileSync('git', ['-C', root, 'hash-object', '-t', 'tree', '-w', '--literally', '--stdin'], { input: tree }).toString().trim();
    const c = git('commit-tree', id, '-p', b, '-m', 'historic');
    agrees(root, [a, b, c]);
  });

  it('notices objects packed or fetched after its first read', () => {
    write('f', '1'); const a = commit();
    git('repack', '-qad');
    const objects = GitObjects.at(root)!;
    expect(objects.hasCommit(a)).toBe(true);
    write('f', '2'); const b = commit();
    git('repack', '-qad');
    expect(objects.diff(a, b)).toEqual(expected(root, a, b));
  });

  it('rejects corruption, absent objects, other types and unsupported storage', () => {
    write('f', 'first'); write('g', 'second'); const a = commit();
    const objects = GitObjects.at(root)!;
    const [f, g] = [git('rev-parse', 'HEAD:f'), git('rev-parse', 'HEAD:g')];
    const file = (id: string) => join(root, '.git/objects', id.slice(0, 2), id.slice(2));
    expect(objects.blobs([f])[0]!.toString()).toBe('first');
    expect(() => objects.blobs(['1'.repeat(40)])).toThrow(/Unavailable/);
    expect(() => objects.blobs([a])).toThrow(/Unavailable/);
    expect(() => objects.hasCommit('HEAD')).toThrow(/Unsupported/);
    renameSync(file(g), file(f));
    expect(() => objects.blobs([f])).toThrow(/digest mismatch/);
    vi.stubEnv('GIT_OBJECT_DIRECTORY', join(root, '.git/objects'));
    expect(GitObjects.at(root)).toBeUndefined();
    vi.unstubAllEnvs();
    expect(GitObjects.at(base)).toBeUndefined();
    const other = join(base, 'sha256');
    run(base, 'init', '-q', '--object-format=sha256', other);
    expect(GitObjects.at(other)).toBeUndefined();
  });
});

it('continues a snapshot without a process, and falls back to Git when it cannot', () => {
  write('a.ts', 'export const a = 1\n'); write('b.ts', 'export const b = 1\n');
  const first = commit();
  write('a.ts', 'export const a = 2\n');
  const second = commit();
  write('b.ts', 'export const b = 2\n');
  const third = commit();
  const cold = new GitSource(root, { revision: first });
  const facts = (s: GitSource) => ({ sha: s.sha, changed: s.changed, files: [...s.blobs], stats: s.stats,
    now: s.readFile('a.ts'), before: s.previousFile('a.ts') });
  const next = facts(new GitSource(root, { revision: second }, first, cold));
  expect(next).toMatchObject({ changed: ['a.ts'], now: 'export const a = 2\n', before: 'export const a = 1\n' });

  const path = process.env.PATH;
  vi.stubEnv('PATH', '');
  const warm = new GitSource(root, { revision: second }, first, new GitSourceCopy(root, first, path!));
  expect(facts(warm)).toMatchObject({ sha: second, changed: ['a.ts'], now: next.now, before: next.before });
  expect(warm.descendsFrom(first)).toBe(true);
  expect(warm.descendsFrom(third)).toBe(false);
  vi.stubEnv('PATH', path!);

  // Any storage the reader declines produces the same facts through Git.
  vi.stubEnv('GIT_DIR', join(root, '.git'));
  const spawned = new GitSource(root, { revision: second }, first, new GitSource(root, { revision: first }));
  expect(facts(spawned)).toEqual(next);
  expect(spawned.descendsFrom(first)).toBe(false);
});

/** A first snapshot needs Git even when its successors must not. */
class GitSourceCopy extends GitSource {
  constructor(root: string, revision: string, path: string) {
    const saved = process.env.PATH;
    process.env.PATH = path;
    try { super(root, { revision }); } finally { process.env.PATH = saved; }
  }
}
