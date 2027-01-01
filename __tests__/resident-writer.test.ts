/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/**
 * `spannercg sync` through the background helper. The helper must publish what
 * the command would have published, to the same place and as the same account,
 * or leave the work to the command.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CodeGraph from '../src';
import { handleFloatingBegin } from '../src/db/spanner-client';
import { SpannerStore } from '../src/db/spanner-store';
import { addSync, helperUse, syncViaDaemon } from '../src/mcp/cli-client';
import { getDaemonPidPath, getDaemonRuntimeDir, getDaemonSocketCandidates } from '../src/mcp/daemon-paths';
import { BUSY_WAIT_MS, MCPEngine } from '../src/mcp/engine';
import { MCPSession } from '../src/mcp/session';
import { SocketTransport } from '../src/mcp/transport';
import { CodeGraphPackageVersion } from '../src/mcp/version';
import { keepsIdentity, writerIdentity } from '../src/mcp/writer-identity';
import { RegistryStore } from '../src/registry/registry-store';

const CLI = join(__dirname, '..', 'dist', 'bin', 'codegraph.js');
const dirs: string[] = [];
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'cg-writer-'))); dirs.push(d); return d; };
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('writer identity', () => {
  const base = { HOME: '/nowhere', SPANNERCG_SPANNER_DATABASE: 'cg-a' };

  it.each([
    ['another database', { SPANNERCG_SPANNER_DATABASE: 'cg-b' }], ['another repo', { SPANNERCG_REGISTRY_REPO_ID: 'org/b' }],
    ['an emulator', { SPANNER_EMULATOR_HOST: '127.0.0.1:1' }], ['another project', { GOOGLE_CLOUD_PROJECT: 'p' }],
    ['another gcloud profile', { CLOUDSDK_CONFIG: '/x' }], ['another machine config', { XDG_CONFIG_HOME: '/x' }],
    ['a proxy', { https_proxy: 'http://x' }], ['another trust store', { NODE_EXTRA_CA_CERTS: '/x' }],
    ['a redirected Git directory', { GIT_DIR: '/x' }], ['a redirected Git index', { GIT_INDEX_FILE: '/x' }],
    ['another storage policy', { SPANNERCG_STORE_SOURCE: '1' }], ['another home', { HOME: '/elsewhere' }],
    ['an older extraction setting', { CODEGRAPH_VALUE_REFS: '0' }],
  ])('differs for %s', (_, change) => {
    expect(writerIdentity({ ...base, ...change })).not.toBe(writerIdentity(base));
  });

  it('ignores the terminal and our own plumbing', () => {
    expect(writerIdentity({ TERM: 'xterm', GIT_EDITOR: 'true', PWD: '/x', SPANNERCG_DAEMON_INTERNAL: '1',
      SPANNERCG_HOST_PPID: '1', SPANNERCG_WASM_RELAUNCHED: '1', ...base })).toBe(writerIdentity(base));
  });

  it('follows the content of the credentials file, and keeps only a fixed account', () => {
    const file = join(temp(), 'adc.json'), env = { ...base, GOOGLE_APPLICATION_CREDENTIALS: file };
    const as = (value: unknown) => { writeFileSync(file, JSON.stringify(value)); return writerIdentity(env); };
    const first = as({ type: 'authorized_user', refresh_token: 'one' });
    expect(keepsIdentity(env)).toBe(true);
    expect(as({ type: 'authorized_user', refresh_token: 'two' })).not.toBe(first);
    as({ type: 'external_account' });
    expect(keepsIdentity(env)).toBe(false);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('publishing from the helper', () => {
  /** An engine whose served graph and publishing handle are fakes that log. */
  function helper(push: () => Promise<unknown> = async () => ({ filesPushed: 1 })) {
    const root = temp(), order: string[] = [], synced = { filesAdded: 0, filesModified: 1, filesRemoved: 0, nodesUpdated: 2, durationMs: 1 };
    const cg = { isAttached: () => false, reopenIfReplaced: vi.fn(), hasSpannerBackend: () => true, close: vi.fn(),
      sync: vi.fn(async () => { order.push('sync'); return synced; }) };
    const writer = { connected: true, reopenIfReplaced: vi.fn(), writerConnected: async () => writer.connected,
      close: () => { order.push('close'); },
      pushToSpanner: vi.fn(async (_opts?: unknown) => { order.push('push'); return push(); }) };
    vi.spyOn(CodeGraph, 'open').mockImplementation(async () => { order.push('open'); return writer as unknown as CodeGraph; });
    const engine = new MCPEngine({ watch: false });
    engine.setProjectPathHint(root);
    Object.assign(engine, { cg });
    engine.ensureInitialized = async () => {};
    return { engine, cg, writer, order, root, ask: (more = {}) => engine.syncAndPublish({ root, identity: writerIdentity(), ...more }) };
  }

  it('syncs, publishes and keeps its connections for the same caller', async () => {
    const { cg, writer, order, ask, engine } = helper();
    expect(await ask({ noScip: true, storeSource: false })).toMatchObject({ sync: { filesModified: 1 }, push: { filesPushed: 1 } });
    expect(writer.pushToSpanner).toHaveBeenCalledWith({ noScip: true, storeSource: false });
    await ask();
    expect(order).toEqual(['sync', 'open', 'push', 'sync', 'push']);
    // An index rebuilt at the same path is picked up by both handles.
    expect(cg.reopenIfReplaced).toHaveBeenCalledTimes(2);
    expect(writer.reopenIfReplaced).toHaveBeenCalledTimes(2);
    engine.stop();
    expect(order.at(-1)).toBe('close');
  });

  it('touches nothing for another identity, another project, an attached clone or an unsettled account', async () => {
    const { cg, order, ask, engine } = helper();
    expect(await ask({ identity: 'other' })).toHaveProperty('declined');
    expect(await ask({ root: '/other' })).toHaveProperty('declined');
    cg.isAttached = () => true;
    expect(await ask()).toHaveProperty('declined');
    cg.isAttached = () => false;
    // AWS keys, token files and commands all sit outside the digest.
    const file = join(temp(), 'adc.json');
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', file);
    writeFileSync(file, '{"type":"external_account","credential_source":{"environment_id":"aws1"}}');
    expect(await ask()).toHaveProperty('declined');
    expect(order).toEqual([]);
    engine.stop();
  });

  it('reconnects when the account changes, the connection is lost or a publication failed', async () => {
    let fail = false;
    const { writer, order, ask, engine } = helper(async () => {
      if (fail) throw Object.assign(new Error('denied'), { name: 'SpannerBackendError', grpcCode: 7 });
      return { filesPushed: 1 };
    });
    const next = async () => { order.length = 0; const r = await ask(); return [r, [...order]] as const; };
    const file = join(temp(), 'adc.json');
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', file);
    writeFileSync(file, '{"type":"authorized_user","refresh_token":"one"}');
    await ask();
    writeFileSync(file, '{"type":"authorized_user","refresh_token":"two"}');
    expect((await next())[1]).toEqual(['sync', 'close', 'open', 'push']);
    writer.connected = false;
    expect((await next())[1]).toEqual(['sync', 'close', 'open', 'push']);
    writer.connected = fail = true;
    const [reply, steps] = await next();
    expect(reply).toMatchObject({ sync: { filesModified: 1 }, pushError: { name: 'SpannerBackendError', message: 'denied', code: 7 } });
    expect(steps).toEqual(['sync', 'push', 'close']);
    engine.stop();
  });

  it('notices databases that were dropped, and a server that stopped answering', async () => {
    const root = temp();
    writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
    const cg = CodeGraph.initSync(root), internals = cg as unknown as { spannerStore: unknown; writerRegistry: unknown };
    expect(await cg.writerConnected()).toBe(true);
    const store = (getMetadata: () => Promise<unknown>) => ({ getMetadata, close: async () => {} });
    const registry = (ping: () => Promise<unknown>) => ({ store: { ping, close: async () => {} } });
    const gone = async () => { throw new Error('5 NOT_FOUND: Session not found'); };
    internals.spannerStore = store(async () => '1');
    internals.writerRegistry = registry(async () => {});
    expect(await cg.writerConnected()).toBe(true);
    internals.writerRegistry = registry(gone);
    expect(await cg.writerConnected()).toBe(false);
    internals.writerRegistry = registry(async () => {});
    internals.spannerStore = store(gone);
    expect(await cg.writerConnected()).toBe(false);
    internals.spannerStore = store(() => new Promise(() => {}));
    expect(await cg.writerConnected(20)).toBe(false);
    cg.close();
  });

  it('reconnects if the project moved to another database since the last publication', async () => {
    const root = temp();
    writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
    vi.spyOn(SpannerStore, 'open').mockReturnValue(
      { getMetadata: async () => null, close: async () => {}, scipCoverageExists: async () => false } as unknown as SpannerStore);
    vi.spyOn(RegistryStore, 'openOrCreate').mockRejectedValue(new Error('reached the registry'));
    // The identity covers the environment. The repo ID and machine config are files.
    vi.stubEnv('SPANNERCG_SPANNER_INSTANCE', 'i');
    vi.stubEnv('SPANNERCG_SPANNER_PROJECT', 'p');
    vi.stubEnv('SPANNERCG_SPANNER_DATABASE', 'shared:pool-g');
    const cg = CodeGraph.initSync(root);
    const place = (repoId: string) => {
      writeFileSync(join(root, 'spannercg.json'), JSON.stringify({ repoId }));
      return cg.pushToSpanner().catch((e: Error) => e);
    };
    expect(await place('org/a')).toMatchObject({ message: 'reached the registry' });
    expect(await place('org/b')).toMatchObject({ name: 'WriterPlacementError' });
    cg.close();

    let moved = true;
    const { order, ask, engine } = helper(async () => {
      if (moved) { moved = false; throw Object.assign(new Error('Writer placement changed.'), { name: 'WriterPlacementError' }); }
      return { filesPushed: 1 };
    });
    expect(await ask()).toMatchObject({ push: { filesPushed: 1 } });
    expect(order).toEqual(['sync', 'open', 'push', 'close', 'open', 'push']);
    engine.stop();
  });

  it('runs one publication at a time', async () => {
    const { order, ask, engine } = helper(() => new Promise(r => setTimeout(() => { order.push('pushed'); r({}); }, 10)));
    await Promise.all([ask(), ask()]);
    expect(order).toEqual(['sync', 'open', 'push', 'pushed', 'sync', 'push', 'pushed']);
    engine.stop();
  });

  it('hands the work back when an earlier publication is stuck, and recovers after it', async () => {
    let release!: (result: unknown) => void;
    const { order, ask, engine } = helper(() => new Promise(r => { release = r; }));
    vi.useFakeTimers();
    try {
      const stuck = ask();
      await vi.advanceTimersByTimeAsync(0);
      const next = ask();
      await vi.advanceTimersByTimeAsync(BUSY_WAIT_MS);
      expect(await next).toEqual({ declined: 'another publication is still running' });
      release({ filesPushed: 1 });
      expect(await stuck).toHaveProperty('push');
      const after = ask();
      await vi.advanceTimersByTimeAsync(0);
      release({ filesPushed: 1 });
      expect(await after).toHaveProperty('push');
      expect(order).toEqual(['sync', 'open', 'push', 'sync', 'push']);
    } finally { vi.useRealTimers(); engine.stop(); }
  });

  it('notices an edited machine config before it publishes', async () => {
    const { ask, engine, order } = helper();
    vi.spyOn(engine, 'refreshConfigIfChanged').mockImplementation(() => { order.push('config'); });
    await ask();
    expect(order[0]).toBe('config');
    engine.stop();
  });

  it('publishes through a handle of its own, so the watcher can still sync', async () => {
    const root = temp(), file = join(root, 'a.ts');
    vi.stubEnv('SPANNERCG_NO_WATCH', '1');
    vi.stubEnv('SPANNERCG_SPANNER_INSTANCE', 'i');
    vi.stubEnv('SPANNERCG_SPANNER_PROJECT', 'p');
    vi.stubEnv('SPANNERCG_SPANNER_DATABASE', 'cg-x');
    writeFileSync(file, 'export const a = 1;\n');
    const graph = CodeGraph.initSync(root);
    await graph.indexAll();
    graph.close();
    let stalled!: (handle: CodeGraph) => void, release!: () => void;
    const reached = new Promise<CodeGraph>(r => { stalled = r; }), wait = new Promise<void>(r => { release = r; });
    vi.spyOn(CodeGraph.prototype, 'pushToSpanner').mockImplementation(async function (this: CodeGraph) {
      stalled(this);
      await wait;
      return { filesPushed: 0 } as never;
    });
    const engine = new MCPEngine({ watch: false });
    engine.setProjectPathHint(root);
    const served = await CodeGraph.open(root);
    Object.assign(engine, { cg: served });
    engine.ensureInitialized = async () => {};
    const reply = engine.syncAndPublish({ root, identity: writerIdentity() });
    expect(await reached).not.toBe(served);
    writeFileSync(file, 'export const a = 1;\nexport function added(): number { return 2; }\n');
    expect(await served.sync()).toMatchObject({ filesModified: 1 });
    release();
    expect(await reply).toHaveProperty('push');
    engine.stop();
  });

  it('is offered to our CLI on the daemon socket only, never as a tool', async () => {
    const { engine, root, order } = helper();
    const ask = async (opts: { publish?: boolean }, method = 'spannercg/sync') => {
      const wire = new PassThrough(), sent: string[] = [];
      const socket = Object.assign(wire, {}) as unknown as net.Socket;
      const transport = new SocketTransport(socket);
      vi.spyOn(transport, 'sendResult').mockImplementation((_, r) => { sent.push(JSON.stringify(r)); });
      vi.spyOn(transport, 'sendError').mockImplementation((_, code) => { sent.push(String(code)); });
      const session = new MCPSession(transport, engine, opts);
      await (session as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage(
        { jsonrpc: '2.0', id: 1, method, params: { root, identity: writerIdentity() } });
      return sent[0];
    };
    expect(await ask({})).toBe('-32601');
    expect(order).toEqual([]);
    expect(await ask({ publish: true })).toContain('filesPushed');
    const { tools } = await import('../src/mcp/tools');
    expect(tools.map(t => t.name).join()).not.toMatch(/sync|publish|push/);
    engine.stop();
  });
});

it('survives a transaction that the Spanner client restarts and nobody awaits', async () => {
  const seen = vi.fn(), failing = async () => { throw new Error('5 NOT_FOUND: Session not found'); };
  class Transaction { begin(): Promise<unknown> { return failing(); } }
  const mod = handleFloatingBegin(handleFloatingBegin({ Transaction }));
  process.on('unhandledRejection', seen);
  try {
    void new mod.Transaction().begin();
    await new Promise(r => setTimeout(r, 10));
    expect(seen).not.toHaveBeenCalled();
    await expect(new mod.Transaction().begin()).rejects.toThrow('NOT_FOUND');
  } finally { process.off('unhandledRejection', seen); }
});

describe('choosing the helper', () => {
  it('only uses one that could serve the caller, and only starts one that can run', () => {
    const root = temp(), home = temp(), env = { HOME: home };
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    expect(helperUse(root, env)).toEqual({ use: true, start: true });
    expect(helperUse(root, { ...env, CI: 'true' })).toEqual({ use: true, start: false });
    expect(helperUse(root, { ...env, CI: 'false', SPANNERCG_NO_DAEMON: '0' })).toEqual({ use: true, start: true });
    expect(helperUse(root, { ...env, SPANNERCG_NO_DAEMON: '1' })).toEqual({ use: false, start: false });
    // The helper would decline every request for an account that can change unseen.
    const file = join(home, 'adc.json');
    writeFileSync(file, '{"type":"impersonated_service_account"}');
    expect(helperUse(root, { ...env, GOOGLE_APPLICATION_CREDENTIALS: file })).toEqual({ use: false, start: false });
    const blocked = temp();
    writeFileSync(join(blocked, '.spannercg'), '');
    vi.stubEnv('HOME', blocked);
    vi.stubEnv('USERPROFILE', blocked);
    expect(helperUse(root, { HOME: blocked })).toEqual({ use: true, start: false });
  });

  it('counts a file once if it changed both before and after the helper started', () => {
    const one = { filesChecked: 3, filesAdded: 0, filesModified: 1, filesRemoved: 0, nodesUpdated: 2, durationMs: 5 };
    expect(addSync({ ...one, filesModified: 2, filesRemoved: 1, changedFilePaths: ['a.ts', 'b.ts'] }, { ...one, changedFilePaths: ['a.ts'] }))
      .toMatchObject({ filesModified: 2, filesRemoved: 1, nodesUpdated: 4, durationMs: 10 });
    expect(addSync({ ...one, changedFilePaths: ['a.ts'] }, { ...one, changedFilePaths: ['c.ts'] })).toMatchObject({ filesModified: 2 });
  });
});

describe.skipIf(process.platform === 'win32')('asking the helper', () => {
  async function serve(answer: (sock: net.Socket) => void, root = temp()) {
    mkdirSync(getDaemonRuntimeDir(root), { recursive: true });
    dirs.push(getDaemonRuntimeDir(root));
    const server = net.createServer(sock => {
      sock.on('error', () => {});
      sock.write(JSON.stringify({ spannercg: CodeGraphPackageVersion, pid: process.pid, protocol: 1 }) + '\n');
      sock.on('data', chunk => {
        for (const line of String(chunk).split('\n')) {
          if (line.includes('"initialize"')) sock.write('{"jsonrpc":"2.0","id":1,"result":{}}\n');
          if (line.includes('spannercg/sync')) answer(sock);
        }
      });
    });
    await new Promise<void>(r => server.listen(getDaemonSocketCandidates(root)[0], r));
    return { root, stop: () => server.close() };
  }
  const reply = (body: unknown) => (sock: net.Socket) => { sock.write(JSON.stringify({ jsonrpc: '2.0', id: 2, ...body as object }) + '\n'); };

  it.each<[string, (sock: net.Socket) => void]>([
    ['declines', reply({ result: { declined: 'x' } })],
    ['predates the request', reply({ error: { code: -32601, message: 'Method not found' } })],
    ['dies during it', sock => { sock.destroy(); }],
  ])('leaves the work to the command if it %s', async (_, answer) => {
    const { root, stop } = await serve(answer);
    try { expect(await syncViaDaemon(root, {})).toBeNull(); } finally { stop(); }
  });

  it('adds what the startup sync changed only for the command that started the helper', async () => {
    const one = { filesChecked: 1, filesAdded: 0, filesModified: 1, filesRemoved: 0, nodesUpdated: 1, durationMs: 1 };
    const answer = reply({ result: { sync: { ...one, filesModified: 0 }, startup: one } });
    const { root, stop } = await serve(answer);
    let started: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      expect(await syncViaDaemon(root, {})).toMatchObject({ sync: { filesModified: 0 } });
      const fresh = temp();
      const done = await syncViaDaemon(fresh, {}, { spawnDaemon: r => { void serve(answer, r).then(s => { started = s; }); } });
      expect(done).toMatchObject({ sync: { filesModified: 1 } });
    } finally { stop(); started?.stop(); }
  });

  it('reports a sync that failed instead of repeating it', async () => {
    const { root, stop } = await serve(reply({ error: { code: -32603, message: 'disk full' } }));
    try { await expect(syncViaDaemon(root, {})).rejects.toThrow('disk full'); } finally { stop(); }
  });

  it('leaves the work to the command if none is running', async () => {
    expect(await syncViaDaemon(temp(), {})).toBeNull();
  });
});

const emulator = /^127\.0\.0\.1:\d+$/.test(process.env.SPANNER_EMULATOR_HOST ?? '') && !!process.env.SPANNERCG_SPANNER_TEST_INSTANCE;

it.runIf(emulator && existsSync(CLI))('publishes the rows that the command would have published', async () => {
  const base = temp(), id = Date.now().toString(36);
  const cfg = { backend: 'cloud' as const, instance: process.env.SPANNERCG_SPANNER_TEST_INSTANCE!, gcpProjectId: process.env.SPANNERCG_SPANNER_TEST_PROJECT };
  const via = join(base, 'via'), own = join(base, 'own'), other = join(base, 'other');
  const files: Record<string, string> = {
    'src/shape.ts': 'export abstract class Base {\n  abstract area(): number;\n  describe(): string { return format(this.area()); }\n}\nexport function format(v: number): string { return "v" + v; }\n',
    'src/box.ts': 'import { Base, format } from "./shape";\nexport class Box extends Base {\n  area(): number { return 4; }\n  label(): string { return format(this.area()) + missing(); }\n}\n',
    'src/main.ts': 'import { Box } from "./box";\nexport function main(): string { return new Box().describe(); }\n',
  };
  const env = (db: string, more = {}): NodeJS.ProcessEnv => {
    const { CI: _ci, SPANNERCG_NO_DAEMON: _no, ...rest } = process.env;
    return { ...rest, METADATA_SERVER_DETECTION: 'none', SPANNERCG_TELEMETRY: '0', SPANNERCG_NO_WATCH: '1',
      SPANNERCG_SPANNER_BACKEND: 'cloud', SPANNERCG_SPANNER_INSTANCE: cfg.instance, SPANNERCG_SPANNER_PROJECT: cfg.gcpProjectId,
      SPANNERCG_SPANNER_DATABASE: `cg-${db}${id}`, SPANNERCG_REGISTRY_DATABASE: `catalog-${db}${id}`, SPANNERCG_REGISTRY_REPO_ID: 'org/w', ...more };
  };
  const run = (dir: string, db: string, ...args: string[]) =>
    execFileSync(process.execPath, [CLI, 'sync', dir, ...args], { env: env(db), encoding: 'utf8', timeout: 60_000 });
  const pid = (dir: string) => existsSync(getDaemonPidPath(dir)) ? JSON.parse(readFileSync(getDaemonPidPath(dir), 'utf8')).pid as number : null;
  const rows = async (db: string) => {
    const store = SpannerStore.open({ ...cfg, database: `cg-${db}${id}` });
    const q = (sql: string) => (store as unknown as { q(sql: string): Promise<Record<string, unknown>[]> }).q(sql);
    try {
      return {
        files: await q('SELECT * EXCEPT (indexed_at, modified_at) FROM files ORDER BY path'),
        nodes: await q('SELECT * EXCEPT (updated_at, file_seq) FROM nodes ORDER BY id'),
        edges: await q('SELECT * FROM edges ORDER BY id, target, kind, line_key, col_key'),
        refs: await q('SELECT * EXCEPT (ref_id, seq) FROM unresolved_refs ORDER BY file_path, from_node_id, reference_name, line, col'),
        published: (await q("SELECT value FROM project_metadata WHERE key = 'publication_id'"))[0],
      };
    } finally { await store.close(); }
  };
  const same = async () => {
    const [a, b] = [await rows('via'), await rows('own')];
    expect(a.files.length).toBeGreaterThan(0);
    expect({ ...a, published: 0 }).toEqual({ ...b, published: 0 });
    return a;
  };
  dirs.push(getDaemonRuntimeDir(via), getDaemonRuntimeDir(own), getDaemonRuntimeDir(other));
  try {
    mkdirSync(join(via, 'src'), { recursive: true });
    for (const [p, text] of Object.entries(files)) writeFileSync(join(via, p), text);
    execFileSync('git', ['init', '-q', via]);
    execFileSync('git', ['-C', via, 'add', '-A']);
    execFileSync('git', ['-C', via, '-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '-qm', 'one']);
    const graph = CodeGraph.initSync(via);
    await graph.indexAll();
    graph.close();
    cpSync(via, own, { recursive: true });
    cpSync(via, other, { recursive: true });
    const both = (change: (dir: string) => void) => {
      change(via); change(own);
      const out = run(via, 'via');
      expect(run(own, 'own', '--no-daemon')).toContain('Done');
      return out;
    };
    const edit = (path: string, from: string, to: string) => (dir: string) =>
      writeFileSync(join(dir, path), readFileSync(join(dir, path), 'utf8').replace(from, to));

    // An option that starts the helper must not become part of its environment.
    run(via, 'via', '--no-store-source');
    run(own, 'own', '--no-daemon');
    const helper = pid(via);
    expect(helper).not.toBeNull();
    expect(both(() => {})).not.toContain('Scanning');
    expect(pid(own)).toBeNull();
    await same();

    expect(both(edit('src/box.ts', 'return 4', 'const side = 2;\n    return format(side).length'))).toContain('Synced 1 changed file');
    both(dir => writeFileSync(join(dir, 'src/new.ts'), 'export function missing(): string { return ""; }\n'));
    await same();
    both(dir => renameSync(join(dir, 'src/shape.ts'), join(dir, 'src/form.ts')));
    both(edit('src/box.ts', './shape', './form'));
    both(dir => rmSync(join(dir, 'src/main.ts')));
    const before = await same();

    // Another writer publishes to the same graph between two of the helper's.
    edit('src/shape.ts', 'format(v', 'format(width')(other); // a clone that is behind
    run(other, 'via', '--no-daemon');
    expect((await rows('via')).nodes).not.toEqual(before.nodes);
    both(edit('src/new.ts', 'return ""', 'return "x"'));
    await same();
    expect(pid(via)).toBe(helper);

    // The graph database is dropped under the helper's open connection.
    const dropped = SpannerStore.open({ ...cfg, database: `cg-via${id}` });
    await dropped.dropDatabase();
    await dropped.close();
    expect(run(via, 'via')).toContain('updated 3 files');
    const after = await same();
    expect(pid(via)).toBe(helper);

    // The helper still serves the first database. This one is not its to publish.
    expect(run(via, 'else')).toContain('updated 3 files');
    expect((await rows('else')).nodes).toEqual(after.nodes);
    expect(await rows('via')).toEqual(after);
    expect(pid(via)).toBe(helper);
  } finally {
    for (const dir of [via, own, other]) { const p = pid(dir); if (p) try { process.kill(p); } catch { /* gone */ } }
    await new Promise(r => setTimeout(r, 300));
  }
}, 150_000);
