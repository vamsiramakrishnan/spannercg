/**
 * Copyright 2026 Google LLC
 * Use of this source code is governed by the MIT license in LICENSE.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SpannerStore } from '../src/db/spanner-store';
import { executeDropRepo, planDropRepo } from '../src/registry/drop-repo';
import { JobLedger, newJobId } from '../src/registry/job-ledger';
import { RegistryStore, type SegmentWriterHead } from '../src/registry/registry-store';

const head = (): SegmentWriterHead => ({ repo_id: 'org/a', graph_database: 'shared:g', head_sha: 'old',
  segment_root: 'root-1', writer_epoch: 4, active_job_id: null, artifact_policy: 'optional' }) as SegmentWriterHead;
const publish = { targetSha: 'new', artifactCarried: false, segmentRoot: 'root-2',
  receipts: { upserts: new Map([['a.ts', 'f']]), removed: ['b.ts'] } };

function fixture(current: Partial<SegmentWriterHead> | null) {
  const writes: [string, string, unknown][] = [];
  const record = (op: string) => (table: string, rows: unknown) => { writes.push([op, table, rows]); };
  const txn = { read: async () => [current ? [{ ...head(), ...current }] : []], insert: record('insert'),
    update: record('update'), upsert: record('upsert'), deleteRows: record('delete'),
    commit: vi.fn(), rollback: vi.fn() };
  const ledger = new JobLedger({ runTransaction: (f: (t: typeof txn) => unknown) => f(txn) } as unknown as RegistryStore);
  return { ledger, txn, writes, handle: ledger.continueSegments(head(), 'job')! };
}

it('continues only a published, unclaimed root that no artifact policy guards', () => {
  const { ledger } = fixture({});
  expect(ledger.continueSegments(head(), 'job')).toMatchObject({ epoch: 5, segmentRoot: 'root-1' });
  for (const other of [undefined, null, { segment_root: null }, { head_sha: null }, { active_job_id: 'x' },
    { artifact_policy: 'required' as const }]) {
    expect(ledger.continueSegments(other && { ...head(), ...other } as SegmentWriterHead, 'job')).toBeUndefined();
  }
});

it('claims, stores receipts and advances the head in one commit', async () => {
  const { ledger, txn, writes, handle } = fixture({});
  expect(await ledger.commitPoint(handle, publish)).toBe(true);
  expect(txn.commit).toHaveBeenCalledTimes(1);
  expect(txn.rollback).not.toHaveBeenCalled();
  const events = writes.filter(w => w[1] === 'job_events').map(w => w[2]);
  expect(events).toMatchObject([
    { seq: 1, from_state: null, to_state: 'PENDING' }, { seq: 2, from_state: 'PENDING', to_state: 'PUSH_GRAPH' },
    { seq: 3, from_state: 'PUSH_GRAPH', to_state: 'PUSH_REGISTRY' }, { seq: 4, from_state: 'PUSH_REGISTRY', to_state: 'DONE' }]);
  expect(writes).toContainEqual(['insert', 'index_jobs', expect.objectContaining({ epoch: 5, target_sha: 'new' })]);
  const repo = Object.assign({}, ...writes.filter(w => w[1] === 'repos').map(w => w[2]));
  expect(repo).toMatchObject({ writer_epoch: 5, head_sha: 'new', segment_root: 'root-2', active_job_id: null });
});

it.each<[string, Partial<SegmentWriterHead> | null]>([
  ['deleted scope', null], ['epoch', { writer_epoch: 5 }], ['head', { head_sha: 'else' }], ['root', { segment_root: 'root-x' }],
  ['database', { graph_database: 'shared:h' }], ['policy', { artifact_policy: 'required' }], ['live writer', { active_job_id: 'x' }],
])('writes nothing if the %s changed since it was read', async (_, changed) => {
  const { ledger, txn, writes, handle } = fixture(changed);
  expect(await ledger.commitPoint(handle, publish)).toBe(false);
  expect(writes).toEqual([]);
  expect(txn.commit).not.toHaveBeenCalled();
  expect(txn.rollback).toHaveBeenCalledTimes(1);
});

it('adopts its own commit after a lost acknowledgement without repeating it', async () => {
  const { ledger, writes, handle } = fixture({ writer_epoch: 5, head_sha: 'new', segment_root: 'root-2' });
  expect(await ledger.commitPoint(handle, publish)).toBe(true);
  expect(writes).toEqual([]);
});

it('refuses to publish anything but a complete segment root without a lease', async () => {
  const { ledger, handle } = fixture({});
  await expect(ledger.commitPoint(handle, { ...publish, targetSha: null })).rejects.toThrow(/segment root/);
  await expect(ledger.commitPoint(handle, { ...publish, artifactCarried: true })).rejects.toThrow(/segment root/);
  await expect(ledger.commitPoint(handle, { targetSha: 'new', artifactCarried: false })).rejects.toThrow(/atomic root/);
});

const local = /^127\.0\.0\.1:\d+$/.test(process.env.SPANNER_EMULATOR_HOST ?? '');
it.runIf(local && !!process.env.SPANNERCG_SPANNER_TEST_INSTANCE)('leaves the same ledger as a leased push and is fenced by any commit in between', async () => {
  const { CodeGraph } = await import('../src');
  const cfg = { backend: 'cloud' as const, instance: process.env.SPANNERCG_SPANNER_TEST_INSTANCE!,
    gcpProjectId: process.env.SPANNERCG_SPANNER_TEST_PROJECT };
  const id = 'f' + Date.now().toString(36), repoId = 'org/fused';
  const graphCfg = { ...cfg, database: 'shared:pool-' + id, repoId }, regCfg = { ...cfg, database: 'catalog-' + id };
  const graph = await SpannerStore.create(graphCfg), registry = await RegistryStore.create(regCfg);
  const root = mkdtempSync(join(tmpdir(), 'cg-fused-')), peer = root + '-peer';
  const git = (...args: string[]) => execFileSync('git',
    ['-C', root, '-c', 'user.name=test', '-c', 'user.email=t@example.org', ...args], { encoding: 'utf8' }).trim();
  const commit = (value: number) => {
    writeFileSync(join(root, 'a.ts'), `export const value${value} = ${value};\n`);
    git('add', '*.ts');
    git('commit', '-qm', 'edit');
    return git('rev-parse', 'HEAD');
  };
  const rows = async (sql: string) => (await registry['db'].run({ sql, json: true }))[0] as Record<string, unknown>[];
  const ledgerOf = async (job: unknown) => ({
    job: (await rows('SELECT * FROM index_jobs')).filter(r => r.job_id === job)
      .map(r => [r.kind, r.state, r.error_stage, r.artifact_uri, r.corpus_hash, !!r.heartbeat_at, !!r.finished_at, r.worker])[0],
    events: (await rows('SELECT * FROM job_events ORDER BY seq')).filter(r => r.job_id === job)
      .map(r => [Number(r.seq), r.from_state, r.to_state]),
  });
  const jobs = () => rows('SELECT job_id, epoch, target_sha, state FROM index_jobs ORDER BY epoch');
  let writer: ReturnType<typeof CodeGraph.initSync> | undefined;
  try {
    for (const [k, v] of Object.entries({ BACKEND: cfg.backend, INSTANCE: cfg.instance, PROJECT: cfg.gcpProjectId,
      DATABASE: graphCfg.database })) vi.stubEnv('SPANNERCG_SPANNER_' + k, v);
    vi.stubEnv('SPANNERCG_REGISTRY_DATABASE', regCfg.database);
    vi.stubEnv('SPANNERCG_REGISTRY_REPO_ID', repoId);
    vi.stubEnv('SPANNERCG_STABLE_IDS', '1');
    vi.stubEnv('SPANNERCG_POSITION_MAPS', '1');
    git('init', '-q');
    const first = commit(1);
    writer = CodeGraph.initSync(root);
    const push = () => writer!.pushToSpanner({ storeSource: true, segments: true });
    await writer.indexAll({ git: { revision: first } });
    await push();
    const claim = vi.spyOn(JobLedger.prototype, 'claim');
    const second = commit(2);
    await writer.sync({ git: { revision: second } });
    await push();
    expect(claim).not.toHaveBeenCalled(); // this is the path under test
    vi.spyOn(JobLedger.prototype, 'continueSegments').mockReturnValueOnce(undefined);
    const third = commit(3);
    await writer.sync({ git: { revision: third } });
    await push();
    expect(claim).toHaveBeenCalledTimes(1);
    const done = await jobs();
    expect(done.map(j => [Number(j.epoch), j.target_sha, j.state])).toEqual([[1, first, 'DONE'], [2, second, 'DONE'], [3, third, 'DONE']]);
    expect(await ledgerOf(done[1]!.job_id)).toEqual(await ledgerOf(done[2]!.job_id));

    // Another writer completes after this one read the head and before it commits.
    const before = await registry.getSegmentHead(repoId);
    const original = JobLedger.prototype.commitPoint;
    vi.spyOn(JobLedger.prototype, 'commitPoint').mockImplementationOnce(async function(this: JobLedger, handle, opts) {
      expect(handle.unclaimed).toBeDefined();
      const other = new JobLedger(registry);
      const taken = await other.claim({ repoId, jobId: newJobId(), kind: 'index', targetSha: third, artifactCarried: false, segments: true });
      if (!taken.claimed) throw Error(taken.reason);
      await other.fail(taken.handle, { stage: 'PUSH_GRAPH', message: 'test' });
      return original.call(this, handle, opts);
    });
    const fourth = commit(4);
    await writer.sync({ git: { revision: fourth } });
    await expect(push()).rejects.toThrow(/fenced/);
    expect((await registry.getSegmentHead(repoId))!.segment_root).toBe(before!.segment_root);
    expect(await registry.getRepo(repoId)).toMatchObject({ head_sha: third, active_job_id: null });
    expect((await jobs()).map(j => j.state)).toEqual(['DONE', 'DONE', 'DONE', 'FAILED']); // none from the loser
    await push();
    expect(await registry.getRepo(repoId)).toMatchObject({ head_sha: fourth, active_job_id: null });

    // What this writer remembers must yield to a head which another one published.
    const receipts = () => registry.getRegistryFiles(repoId);
    const mine = await receipts();
    git('clone', '-q', root, peer);
    const inPeer = (...args: string[]) => execFileSync('git',
      ['-C', peer, '-c', 'user.name=test', '-c', 'user.email=t@example.org', ...args], { encoding: 'utf8' }).trim();
    writeFileSync(join(peer, 'a.ts'), 'export const peer = 1;\n');
    inPeer('commit', '-qam', 'edit');
    const other = CodeGraph.initSync(peer);
    try {
      await other.indexAll({ git: { revision: inPeer('rev-parse', 'HEAD') } });
      await other.pushToSpanner({ storeSource: true, segments: true });
    } finally { await other.close(); }
    const theirs = await receipts();
    expect(theirs).not.toEqual(mine);
    git('pull', '-q', peer, 'HEAD');
    const reverted = commit(4);
    await writer.sync({ git: { revision: reverted } });
    await push();
    expect(await receipts()).toEqual(mine);
    // Return to what the registry held when this writer last read it in full.
    writeFileSync(join(root, 'a.ts'), 'export const peer = 1;\n');
    git('commit', '-qam', 'edit');
    await writer.sync({ git: { revision: git('rev-parse', 'HEAD') } });
    await push();
    expect(await receipts()).toEqual(theirs);

    // Without a lease a drop can run between reading the head and staging.
    const stage = SpannerStore.prototype.stageSegments;
    vi.spyOn(SpannerStore.prototype, 'stageSegments').mockImplementationOnce(async function(this: SpannerStore, ...args) {
      const plan = await planDropRepo(registry, repoId);
      expect(plan.liveWriter).toBeNull();
      await executeDropRepo({ reg: registry, plan, unbindRoot: null, openGraph: async () => SpannerStore.open(graphCfg) });
      return stage.apply(this, args);
    });
    await writer.sync({ git: { revision: commit(6) } });
    await expect(push()).rejects.toThrow(/missing shared graph segment/i);
    expect(await graph.hasStoredSegments()).toBe(false);
    expect(await registry.getRepo(repoId)).toBeNull();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await writer?.close();
    await Promise.all([graph.close(), registry.close()]);
    for (const dir of [root, peer]) rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
