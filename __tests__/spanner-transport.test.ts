/**
 * Copyright 2026 Google LLC
 * Use of this source code is governed by the MIT license in LICENSE.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSegmentEdgeReader } from '../src/db/graph-segments';
import { SpannerStore } from '../src/db/spanner-store';
import { __setSpannerModuleForTests, borrowTransport, readTable, TRANSPORT_IDLE_MS, type SpannerDatabase, type SpannerModule } from '../src/db/spanner-client';

const profile = { backend: 'cloud', instance: 'i', project: 'p' } as const;
function fakeModule() {
  const clients: { close: ReturnType<typeof vi.fn>; databases: { close: ReturnType<typeof vi.fn> }[] }[] = [];
  class Spanner {
    databases: { close: ReturnType<typeof vi.fn> }[] = [];
    close = vi.fn();
    constructor() { clients.push(this); }
    instance() {
      return { database: () => {
        const db = { close: vi.fn(async () => {}) };
        this.databases.push(db);
        return db;
      } };
    }
  }
  return { clients, mod: { Spanner } as unknown as SpannerModule };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(TRANSPORT_IDLE_MS); // leave no connection for the next test
  vi.useRealTimers();
  __setSpannerModuleForTests(null);
  vi.unstubAllEnvs();
});

it('reuses a connection until it has been idle, then closes it once', async () => {
  const { clients, mod } = fakeModule();
  const a = borrowTransport(profile, 'one', mod), b = borrowTransport(profile, 'one', mod);
  const other = borrowTransport(profile, 'two', mod);
  expect([a.reused, b.reused, other.reused]).toEqual([false, true, false]);
  expect(b.db).toBe(a.db);
  expect(other.db).not.toBe(a.db);
  expect(clients).toHaveLength(1);
  await a.release();
  await a.release(); // a second close must not take away another borrower's use
  await other.release();
  await vi.advanceTimersByTimeAsync(TRANSPORT_IDLE_MS * 2);
  expect(clients[0]!.close).not.toHaveBeenCalled();
  await b.release();
  await vi.advanceTimersByTimeAsync(TRANSPORT_IDLE_MS - 1);
  const c = borrowTransport(profile, 'one', mod);
  expect(c.db).toBe(a.db);
  await vi.advanceTimersByTimeAsync(TRANSPORT_IDLE_MS * 2);
  expect(clients[0]!.close).not.toHaveBeenCalled();
  await c.release();
  await vi.advanceTimersByTimeAsync(TRANSPORT_IDLE_MS);
  expect(clients[0]!.close).toHaveBeenCalledTimes(1);
  for (const db of clients[0]!.databases) expect(db.close).toHaveBeenCalledTimes(1);
});

it('never offers a broken connection again but lets current borrowers finish', async () => {
  const { clients, mod } = fakeModule();
  const a = borrowTransport(profile, 'one', mod), b = borrowTransport(profile, 'one', mod);
  await a.release(true);
  expect(clients[0]!.close).not.toHaveBeenCalled();
  const fresh = borrowTransport(profile, 'one', mod);
  expect(fresh.reused).toBe(false);
  expect(clients).toHaveLength(2);
  await b.release();
  expect(clients[0]!.close).toHaveBeenCalledTimes(1);
  expect(clients[1]!.close).not.toHaveBeenCalled();
  await fresh.release();
});

it('separates endpoints, identities, instances and SDK modules', async () => {
  const { clients, mod } = fakeModule(), second = fakeModule();
  const open = [borrowTransport(profile, 'one', mod), borrowTransport({ ...profile, instance: 'j' }, 'one', mod)];
  vi.stubEnv('SPANNER_EMULATOR_HOST', '127.0.0.1:1');
  open.push(borrowTransport(profile, 'one', mod));
  vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', '/other.json');
  open.push(borrowTransport(profile, 'one', mod), borrowTransport(profile, 'one', second.mod));
  expect(open.map(t => t.reused)).toEqual([false, false, false, false, false]);
  expect(clients).toHaveLength(4);
  expect(second.clients).toHaveLength(1);
  for (const t of open) await t.release();
});

it('reads a table in one round trip, and ends the snapshot on failure too', async () => {
  const read = vi.fn(async () => [[{ x: 1 }]] as [unknown[]]), end = vi.fn(), snapshot = vi.fn(() => ({ read, end }));
  const table = vi.fn();
  const db = { table, sessionFactory_: { isMultiplexedEnabled: () => true,
    getSession: (f: (e: null, s: unknown) => void) => f(null, { snapshot }) } } as unknown as SpannerDatabase;
  const bounds = { readTimestamp: { seconds: 1, nanos: 2 } }, query = { keys: ['a'], columns: ['x'] };
  expect(await readTable(db, 't', query, bounds)).toEqual([{ x: 1 }]);
  expect(snapshot).toHaveBeenCalledWith(bounds);
  expect(read).toHaveBeenCalledWith('t', query);
  read.mockRejectedValueOnce(Error('lost'));
  await expect(readTable(db, 't', query)).rejects.toThrow('lost');
  expect(end).toHaveBeenCalledTimes(2);
  expect(table).not.toHaveBeenCalled();
});

it.each([undefined, { isMultiplexedEnabled: () => false, getSession: () => { throw Error('a pooled session would leak'); } }])(
  'uses the public method when sessions are pooled or the SDK differs', async sessionFactory_ => {
    const read = vi.fn(async () => [[{ x: 2 }]]);
    const db = { table: () => ({ read }), sessionFactory_ } as unknown as SpannerDatabase;
    expect(await readTable(db, 't', { keys: ['a'], columns: ['x'] })).toEqual([{ x: 2 }]);
    expect(read).toHaveBeenCalledTimes(1);
  });

it('separates default credentials by home directory and by content', async () => {
  const { mod } = fakeModule(), base = mkdtempSync(join(tmpdir(), 'cg-identity-'));
  const account = (who: string, type = 'authorized_user') => JSON.stringify({ type, who });
  const login = (home: string, who: string) => {
    const file = join(base, home, '.config/gcloud/application_default_credentials.json');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, account(who));
    return file;
  };
  const reused = async () => { const t = borrowTransport(profile, 'one', mod); await t.release(); return t.reused; };
  try {
    for (const k of ['GOOGLE_APPLICATION_CREDENTIALS', 'google_application_credentials', 'CLOUDSDK_CONFIG', 'APPDATA']) vi.stubEnv(k, undefined);
    login('a', 'alice'); const other = login('b', 'bob');
    vi.stubEnv('HOME', join(base, 'a'));
    expect([await reused(), await reused()]).toEqual([false, true]);
    vi.stubEnv('HOME', join(base, 'b'));
    expect([await reused(), await reused()]).toEqual([false, true]);
    login('b', 'carol');
    expect([await reused(), await reused()]).toEqual([false, true]);
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', other);
    expect([await reused(), await reused()]).toEqual([false, true]);
    writeFileSync(other, account('dave'));
    expect(await reused()).toBe(false);
    // The SDK also reads the lowercase name, and treats empty values as unset.
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', '');
    vi.stubEnv('google_application_credentials', other);
    expect([await reused(), await reused()]).toEqual([false, true]);
    writeFileSync(other, account('erin'));
    expect(await reused()).toBe(false);
    vi.stubEnv('google_application_credentials', undefined);
    vi.stubEnv('CLOUDSDK_CONFIG', '');
    expect([await reused(), await reused()]).toEqual([false, true]);
    login('b', 'frank');
    expect(await reused()).toBe(false);
    // These name further sources, which can switch identity while the file stays the same.
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', other);
    for (const type of ['external_account', 'external_account_authorized_user', 'impersonated_service_account', 'later']) {
      writeFileSync(other, account('gina', type));
      const a = borrowTransport(profile, 'one', mod), b = borrowTransport(profile, 'one', mod);
      expect([a.reused, b.reused, a.client === b.client]).toEqual([false, false, false]);
      await a.release();
      expect(a.client.close).toHaveBeenCalledTimes(1);
      expect(b.client.close).not.toHaveBeenCalled();
      await b.release();
    }
    writeFileSync(other, 'not json');
    expect([await reused(), await reused()]).toEqual([false, false]);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

/** A catalog and pool holding one published root, with a switch to fail each connection. */
function published() {
  const cfg = { backend: 'cloud' as const, instance: 'i', database: 'shared:pool-a', repoId: 'org/a' };
  const objects = new Map<string, string>();
  const put = (data: unknown) => {
    const payload = deflateRawSync(JSON.stringify(data)).toString('base64');
    const digest = createHash('sha256').update(payload).digest('hex');
    objects.set(digest, payload);
    return digest;
  };
  const file = { path: 'a', raw: 4096, wire: 4096, body: 'b', graph: put([[], [], []]), sites: put([[], [], []]) };
  const root = put({ v: 1, sha: 's', repoId: cfg.repoId, jobId: 'j', epoch: 1, files: [file],
    metadata: { indexed_commit_sha: 's', push_manifest_job: 'j', 'writer_epoch:org/a': '1' } });
  const clients: { fail: (table: string, read: number) => boolean; reads: number; close: ReturnType<typeof vi.fn> }[] = [];
  let next: typeof clients[number]['fail'] = () => false;
  const mod = { Spanner: class {
    fail = next; reads = 0; close = vi.fn();
    constructor() { clients.push(this); }
    instance() {
      const read = async (table: string) => {
        if (this.fail(table, ++this.reads)) throw Object.assign(Error('14 UNAVAILABLE'), { code: 14 });
        return [table === 'repos' ? [{ segment_root: root, head_sha: 's', graph_database: cfg.database }]
          : [...objects].map(([digest, payload]) => ({ digest, payload }))];
      };
      const session = { snapshot: () => ({ read, end() {} }) };
      return { database: () => ({ close: async () => {}, sessionFactory_: { isMultiplexedEnabled: () => true,
        getSession: (f: (e: null, s: unknown) => void) => f(null, session) } }) };
    }
  } } as unknown as SpannerModule;
  __setSpannerModuleForTests(mod);
  return { clients, open: createSegmentEdgeReader(cfg, { ...cfg, database: 'catalog' }), failNew(f: typeof next) { next = f; } };
}

it.each(['repos', 'pool_graph_segments'])('replaces an inherited connection which fails while reading %s', async table => {
  const { clients, open } = published();
  await open();
  await open();
  expect(clients).toHaveLength(1);
  clients[0]!.fail = t => t === table;
  await open(); // the caller never learns that an idle connection had died
  expect(clients).toHaveLength(2);
  expect(clients[0]!.close).toHaveBeenCalledTimes(1);
  await open();
  expect(clients).toHaveLength(2);
});

it('reports a failure on a connection of its own, once, and does not keep it', async () => {
  const { clients, open, failNew } = published();
  failNew(() => true);
  await expect(open()).rejects.toThrow(/UNAVAILABLE/);
  expect(clients.map(c => c.reads)).toEqual([1]);
  expect(clients[0]!.close).toHaveBeenCalledTimes(1);
  failNew(() => false);
  await open();
  // Failures after the root has been pinned must not return the connection either.
  await vi.advanceTimersByTimeAsync(TRANSPORT_IDLE_MS);
  failNew((_, read) => read === 3);
  const fresh = createSegmentEdgeReader({ backend: 'cloud', instance: 'i', database: 'shared:pool-a', repoId: 'org/a' },
    { backend: 'cloud', instance: 'i', database: 'catalog' });
  await expect(fresh()).rejects.toThrow(/UNAVAILABLE/);
  expect(clients[2]!.close).toHaveBeenCalledTimes(1);
});

it('purges objects that a writer stages while the first pass is running', async () => {
  const rows = new Set(['root', 'old']);
  const db = { run: async () => [[{ one: 1 }]], close: async () => {}, runPartitionedUpdate: async ({ sql }: { sql: string }) => {
    if (!sql.includes('pool_graph_segments')) return;
    const seen = [...rows];
    if (rows.has('root')) rows.add('staged'); // its transaction still saw the published root
    for (const r of seen) rows.delete(r);
  } };
  __setSpannerModuleForTests({ Spanner: class { instance() { return { database: () => db }; } close() {} } } as unknown as SpannerModule);
  const store = SpannerStore.open({ backend: 'cloud', instance: 'i', database: 'shared:pool-a', repoId: 'org/a' });
  await store.purgeSharedGraph('org/a');
  expect([...rows]).toEqual([]);
  await store.close();
});
