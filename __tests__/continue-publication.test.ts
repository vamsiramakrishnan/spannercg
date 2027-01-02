/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Channel } from '@grpc/grpc-js';
import { CodeGraph } from '../src';
import { SpannerStore } from '../src/db/spanner-store';
import { RegistryStore } from '../src/registry/registry-store';

const emulator = /^127\.0\.0\.1:\d+$/.test(process.env.SPANNER_EMULATOR_HOST ?? '') && !!process.env.SPANNERCG_SPANNER_TEST_INSTANCE;
const cfg = { backend: 'cloud' as const, instance: process.env.SPANNERCG_SPANNER_TEST_INSTANCE!,
  gcpProjectId: process.env.SPANNERCG_SPANNER_TEST_PROJECT };
const files: Record<string, string> = {
  'src/shape.ts': 'export abstract class Base {\n  abstract area(): number;\n  describe(): string { return format(this.area()); }\n}\nexport function format(v: number): string { return "v" + v; }\n',
  'src/box.ts': 'import { Base, format } from "./shape";\nexport class Box extends Base {\n  area(): number { return 4; }\n  label(): string { return format(this.area()) + missing(); }\n}\n',
  'src/main.ts': 'import { Box } from "./box";\nexport function main(): string { return new Box().describe(); }\n',
  'src/idle.ts': 'export function idle(): void {}\n',
};
const dirs: string[] = [], open: { close(): unknown }[] = [], databases = new Set<string>();
let n = 0;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const o of open.splice(0)) await o.close();
  for (const database of databases) {
    const store = SpannerStore.open({ ...cfg, database });
    try { await store.dropDatabase(); } finally { await store.close(); }
  }
  databases.clear();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const edit = (dir: string, path: string, from: string, to: string) => {
  const text = readFileSync(join(dir, path), 'utf8');
  expect(text).toContain(from);
  writeFileSync(join(dir, path), text.replace(from, to));
};

/** The next registry transaction fails when it commits. */
function loseRegistryCommit() {
  const real = RegistryStore.prototype.runTransaction;
  vi.spyOn(RegistryStore.prototype, 'runTransaction').mockImplementationOnce(function (this: RegistryStore, fn) {
    return real.call(this, txn => fn(new Proxy(txn, { get: (t, k) => {
      const v = Reflect.get(t, k);
      return k === 'commit' ? async () => { await t.rollback!(); throw Error('registry lost'); } : typeof v === 'function' ? v.bind(t) : v;
    } }))) as never;
  });
}

/** A project that was published once, by a handle that stays open. */
async function fixture(git: boolean) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cg-continue-'))), id = Date.now().toString(36) + n++;
  dirs.push(base);
  const dir = join(base, 'a');
  mkdirSync(join(dir, 'src'), { recursive: true });
  for (const [p, text] of Object.entries(files)) writeFileSync(join(dir, p), text);
  if (git) {
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, 'add', '-A']);
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '-qm', 'one']);
  }
  const env = (db: string) => ({ METADATA_SERVER_DETECTION: 'none', SPANNERCG_TELEMETRY: '0', SPANNERCG_NO_WATCH: '1', SPANNERCG_NO_DAEMON: '1',
    SPANNERCG_SPANNER_BACKEND: 'cloud', SPANNERCG_SPANNER_INSTANCE: cfg.instance, SPANNERCG_SPANNER_PROJECT: cfg.gcpProjectId!,
    SPANNERCG_SPANNER_DATABASE: `cg-${db}${id}`, SPANNERCG_REGISTRY_DATABASE: `catalog-${db}${id}`, SPANNERCG_REGISTRY_REPO_ID: 'org/c' });
  const into = (db: string) => {
    databases.add(`cg-${db}${id}`).add(`catalog-${db}${id}`);
    for (const [k, v] of Object.entries(env(db))) vi.stubEnv(k, v);
  };
  const store = (db: string) => {
    const s = SpannerStore.open({ ...cfg, database: `cg-${db}${id}` });
    open.push(s);
    return s;
  };
  const rows = async (db = 'a') => {
    const q = (sql: string) => (store(db) as unknown as { q(sql: string): Promise<Record<string, unknown>[]> }).q(sql);
    return {
      files: await q('SELECT * EXCEPT (indexed_at, modified_at) FROM files ORDER BY path'),
      nodes: await q('SELECT * EXCEPT (updated_at, file_seq) FROM nodes ORDER BY id'),
      edges: await q('SELECT * FROM edges ORDER BY id, target, kind, line_key, col_key'),
      refs: await q('SELECT * EXCEPT (ref_id, seq) FROM unresolved_refs ORDER BY file_path, from_node_id, reference_name, line, col'),
      // Everything that does not name a run, a time or a local order.
      metadata: (await q('SELECT key, value FROM project_metadata ORDER BY key')).filter(r =>
        !/^(writer_epoch:|push_|publication_id$|last_|index|agg_file_order$|clean_git_base$)/.test(r.key as string))
        .map(r => ({ ...r, value: String(r.value).replace(/"(lastUpdated|dbSizeBytes)":\d+/g, '') })),
    };
  };
  const catalog = async (db = 'a') => {
    const registry = RegistryStore.open({ ...cfg, database: `catalog-${db}${id}` });
    open.push(registry);
    return [...await registry.getRegistryFiles('org/c')].sort();
  };
  into('a');
  const graph = await CodeGraph.init(dir);
  open.push(graph);
  await graph.indexAll();
  await graph.pushToSpanner();

  let clean = 0;
  /** The remote graph must equal what a new clone of this directory publishes. */
  const matchesClean = async () => {
    const db = `clean${clean++}x`, copy = join(base, db);
    cpSync(dir, copy, { recursive: true, filter: p => !p.endsWith('.spannercg') });
    into(db);
    const fresh = await CodeGraph.init(copy);
    try {
      await fresh.indexAll();
      await fresh.pushToSpanner();
    } finally { fresh.close(); into('a'); }
    expect(await rows()).toEqual(await rows(db));
    expect(await catalog()).toEqual(await catalog(db));
  };
  const publish = async () => {
    await graph.sync();
    const call = vi.spyOn(Channel.prototype, 'createCall');
    try {
      const result = await graph.pushToSpanner();
      return { result, rpcs: call.mock.calls.map(c => String(c[0]).split('/').pop()) };
    } finally { call.mockRestore(); }
  };
  const clone = (name: string) => {
    const copy = join(base, name);
    cpSync(dir, copy, { recursive: true });
    return copy;
  };
  return { dir, graph, rows, matchesClean, publish, store, clone };
}

const CONTINUED = ['Commit', 'Commit', 'Commit', 'ExecuteStreamingSql', 'ExecuteStreamingSql', 'StreamingRead'];

describe.runIf(emulator)('continuing the last publication', () => {
  it.each([['Git repository', true], ['plain folder', false]])('sends an edit of a %s in six calls', async (_, git) => {
    const f = await fixture(git);
    edit(f.dir, 'src/box.ts', 'return 4', 'return format(4).length');
    const one = await f.publish();
    expect(one.rpcs.sort()).toEqual(CONTINUED);
    expect(one.result).toMatchObject({ filesPushed: 1, filesDeleted: 0, unchanged: 3, patch: { base: 'journal' },
      registry: { filesPushed: 1, filesRemoved: 0, unchanged: 3 } });
    await f.matchesClean();

    // A new file satisfies a reference elsewhere, one goes, and lines move.
    writeFileSync(join(f.dir, 'src/new.ts'), 'export function missing(): string { return ""; }\n');
    rmSync(join(f.dir, 'src/main.ts'));
    edit(f.dir, 'src/shape.ts', 'export abstract', '// moved\n\nexport abstract');
    const two = await f.publish();
    expect(two.rpcs.sort()).toEqual(CONTINUED);
    expect(two.result).toMatchObject({ filesDeleted: 1, registry: { filesPushed: 2, filesRemoved: 1 } });
    await f.matchesClean();

    // Nothing changed.
    expect((await f.publish()).result).toMatchObject({ filesPushed: 0, filesDeleted: 0, unchanged: 4 });
    await f.matchesClean();
  }, 120_000);

  it('keeps an edit that is indexed while the last one is being sent', async () => {
    const f = await fixture(true);
    edit(f.dir, 'src/box.ts', 'return 4', 'return 5');
    const real = SpannerStore.prototype.finishPublication;
    vi.spyOn(SpannerStore.prototype, 'finishPublication').mockImplementationOnce(async function (this: SpannerStore, ...args) {
      edit(f.dir, 'src/box.ts', 'return 5', 'return format(5).length');
      edit(f.dir, 'src/idle.ts', 'void {}', 'void { later(); }\nexport function later(): void {}');
      await f.graph.sync();
      return real.apply(this, args);
    });
    await f.publish();
    const next = await f.publish();
    expect(next.rpcs.sort()).toEqual(CONTINUED);
    expect(next.result.filesPushed).toBe(2);
    await f.matchesClean();
  }, 120_000);

  it('compares everything after another clone published', async () => {
    const f = await fixture(true), peer = f.clone('peer');
    edit(peer, 'src/shape.ts', '"v" + v', 'String(v)');
    const other = await CodeGraph.open(peer);
    try { await other.sync(); await other.pushToSpanner(); } finally { other.close(); }
    edit(f.dir, 'src/box.ts', 'return 4', 'return 5');
    expect((await f.publish()).rpcs.length).toBeGreaterThan(CONTINUED.length);
    await f.matchesClean();
    edit(f.dir, 'src/box.ts', 'return 5', 'return 6');
    expect((await f.publish()).rpcs.sort()).toEqual(CONTINUED);
    await f.matchesClean();
  }, 120_000);

  it('shows readers the old version until the registry accepts the new one', async () => {
    const f = await fixture(true);
    const published = () => f.store('a').getFileByPath('src/box.ts').then(r => r?.contentHash);
    const before = (await f.rows()).files, old = await published();
    edit(f.dir, 'src/box.ts', 'return 4', 'return 5');
    await f.graph.sync();
    loseRegistryCommit();
    await expect(f.graph.pushToSpanner()).rejects.toThrow('registry lost');
    expect((await f.rows()).files).not.toEqual(before); // The graph has it ...
    const reader = f.store('a');
    await (reader as unknown as { pinPublication(): Promise<unknown> }).pinPublication();
    expect((await reader.getFileByPath('src/box.ts'))?.contentHash).toBe(old); // ... and hides it.
    await f.publish();
    await f.matchesClean();
  }, 120_000);

  it('continues after a failure that sent nothing', async () => {
    const f = await fixture(true);
    edit(f.dir, 'src/box.ts', 'return 4', 'return 5');
    vi.spyOn(RegistryStore.prototype, 'runTransaction').mockRejectedValueOnce(Error('offline'));
    await expect(f.publish()).rejects.toThrow('offline');
    edit(f.dir, 'src/idle.ts', 'idle()', 'rest()');
    const next = await f.publish();
    expect(next.rpcs.sort()).toEqual(CONTINUED);
    expect(next.result.filesPushed).toBe(2);
    expect(next.result.registry).toMatchObject({ filesPushed: 2, durationMs: expect.any(Number) });
    await f.matchesClean();
  }, 120_000);

  it('lets any clone repair a publication that died between the databases', async () => {
    const f = await fixture(true), peer = f.clone('peer');
    edit(f.dir, 'src/shape.ts', 'return format(this.area())', 'return String(this.area())');
    loseRegistryCommit();
    await expect(f.publish()).rejects.toThrow('registry lost');
    // The peer still has the old file, and never heard of the attempt.
    const other = await CodeGraph.open(peer);
    try { await other.sync(); await other.pushToSpanner(); } finally { other.close(); }
    edit(f.dir, 'src/shape.ts', 'return String(this.area())', 'return format(this.area())');
    await f.matchesClean();
  }, 120_000);

  it.each(['before', 'after'])('repairs what a lost acknowledgement left behind, when the edit is undone %s the next publication', async when => {
    const f = await fixture(false);
    // box.ts itself does not change, but its reference to missing() does.
    writeFileSync(join(f.dir, 'src/new.ts'), 'export function missing(): number { return 1; }\n');
    const real = SpannerStore.prototype.finishPublication;
    vi.spyOn(SpannerStore.prototype, 'finishPublication').mockImplementationOnce(async function (this: SpannerStore, ...args) {
      await real.apply(this, args);
      throw Error('acknowledgement lost');
    });
    await expect(f.publish()).rejects.toThrow('acknowledgement lost');
    if (when === 'after') await f.publish();
    rmSync(join(f.dir, 'src/new.ts'));
    await f.publish();
    await f.matchesClean();
  }, 120_000);

  it('writes nothing unless the graph is exactly what it continues', async () => {
    const f = await fixture(false), store = f.store('a');
    const q = async () => Object.fromEntries((await (store as unknown as { q(sql: string): Promise<{ key: string; value: string }[]> })
      .q('SELECT key, value FROM project_metadata')).map(r => [r.key, r.value]));
    const was = await q(), fenceKey = Object.keys(was).find(k => k.startsWith('writer_epoch:'))!;
    const base = { fenceKey, epoch: Number(was[fenceKey]), job: was.push_manifest_job! };
    const build = vi.fn(async () => ({ entries: { push_manifest_job: 'mine' } }));
    expect(await store.continuePublication({ ...base, epoch: base.epoch - 1 }, build)).toBeUndefined();
    expect(await store.continuePublication({ ...base, job: 'other' }, build)).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
    expect(await q()).toEqual(was);
    expect(await store.continuePublication(base, build)).toMatch(/^writing:/);
    // The same base again, now that the graph is being written.
    expect(await store.continuePublication({ ...base, epoch: base.epoch + 1, job: 'mine' }, build)).toBeUndefined();
  }, 120_000);

  it('frees the repository at once if the graph cannot be written', async () => {
    const f = await fixture(true);
    edit(f.dir, 'src/box.ts', 'return 4', 'return 5');
    vi.spyOn(SpannerStore.prototype, 'patchBundles').mockRejectedValueOnce(Error('no patch'));
    await expect(f.publish()).rejects.toThrow('no patch');
    const started = Date.now();
    expect((await f.publish()).rpcs.sort()).toEqual(CONTINUED);
    expect(Date.now() - started).toBeLessThan(5_000);
    await f.matchesClean();
  }, 120_000);
});
