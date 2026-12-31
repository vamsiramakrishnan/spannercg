/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import CodeGraph from '../src';
import { clearAttachCaches } from '../src/db/attach-resolver';
import { SpannerStore } from '../src/db/spanner-store';
import { RepoRouter } from '../src/mcp/repo-router';
import { ToolHandler } from '../src/mcp/tools';
import { collectPortalData } from '../src/portal/collect';
import { buildSymbolGraph, getFileForViewer, popularSymbolHint, searchSymbol, suggestSymbols } from '../src/portal/code-search';
import { RegistryStore } from '../src/registry/registry-store';

const local = /^127\.0\.0\.1:\d+$/.test(process.env.SPANNER_EMULATOR_HOST ?? '');

/** Several files with calls, inheritance, ambiguity and a hub, so that every
 * tool has something to rank, relate and cut. */
const sources = (n: number): Record<string, string> => ({
  'src/shape.ts': `export interface Shape { area(): number; }\nexport abstract class Base implements Shape {\n  abstract area(): number;\n  describe(): string { return format(this.area()); }\n}\nexport function format(value: number): string { return 'v' + value; }\n`,
  'src/circle.ts': `import { Base, format } from './shape';\nexport class Circle extends Base {\n  constructor(private r: number) { super(); }\n  area(): number { return square(this.r) * ${n}; }\n}\nexport function square(x: number): number { return x * x; }\nexport function label(c: Circle): string { return format(c.area()); }\n`,
  'src/box.ts': `import { Base } from './shape';\nimport { square } from './circle';\nexport class Box extends Base {\n  side = 2;\n  area(): number { return square(this.side); }\n}\n`,
  'src/main.ts': `import { Box } from './box';\nimport { Circle, label } from './circle';\nexport function main(): string {\n  const box = new Box();\n  box.describe();\n  return label(new Circle(${n}));\n}\n`,
});

it.runIf(local && !!process.env.SPANNERCG_SPANNER_TEST_INSTANCE).each(['shared:pool-', 'cg-'])('answers every read alike from segments and from rows in %s databases', async placement => {
  const cfg = { backend: 'cloud' as const, instance: process.env.SPANNERCG_SPANNER_TEST_INSTANCE!,
    gcpProjectId: process.env.SPANNERCG_SPANNER_TEST_PROJECT };
  const id = placement.length + Date.now().toString(36), repoId = 'org/shapes';
  const base = mkdtempSync(join(tmpdir(), 'cg-segment-attach-')), root = join(base, 'writer'), clone = join(base, 'clone');
  const git = (...args: string[]) => execFileSync('git',
    ['-C', root, '-c', 'user.name=test', '-c', 'user.email=t@example.org', ...args], { encoding: 'utf8' }).trim();
  const write = (n: number) => {
    for (const [path, text] of Object.entries(sources(n))) writeFileSync(join(root, path), text);
    git('add', '-A', 'src');
    git('commit', '-qm', 'edit ' + n);
    return git('rev-parse', 'HEAD');
  };
  const places = {
    rows: { graph: { ...cfg, database: placement + 'r' + id, repoId }, registry: { ...cfg, database: 'catalog-r' + id } },
    segments: { graph: { ...cfg, database: placement + 's' + id, repoId }, registry: { ...cfg, database: 'catalog-s' + id } },
  };
  type Place = keyof typeof places;
  const at = (place: Place) => {
    vi.stubEnv('SPANNERCG_SPANNER_DATABASE', places[place].graph.database);
    vi.stubEnv('SPANNERCG_REGISTRY_DATABASE', places[place].registry.database);
    clearAttachCaches();
  };
  const open: { close(): unknown }[] = [];
  const keep = <T extends { close(): unknown }>(x: T) => { open.push(x); return x; };
  const publish = async (place: Place, storeSource = true, interrupted = false) => {
    at(place);
    const writer = await CodeGraph.open(root);
    try {
      await writer.sync({ git: { revision: git('rev-parse', 'HEAD') } });
      // Leave one reference as a killed resolution pass would.
      if (interrupted) (writer as unknown as { db: { getDb(): { exec(sql: string): void } } }).db.getDb().exec(
        "UPDATE unresolved_refs SET status = 'pending' WHERE reference_name = 'this.r'");
      return await writer.pushToSpanner({ storeSource, segments: place === 'segments' });
    } finally { writer.close(); }
  };
  const attach = async (place: Place) => { at(place); return keep(await CodeGraph.openForQueries(clone)); };
  try {
    vi.stubEnv('XDG_CONFIG_HOME', join(base, 'config'));
    vi.stubEnv('SPANNERCG_SPANNER_BACKEND', cfg.backend);
    vi.stubEnv('SPANNERCG_SPANNER_INSTANCE', cfg.instance);
    vi.stubEnv('SPANNERCG_SPANNER_PROJECT', cfg.gcpProjectId);
    vi.stubEnv('SPANNERCG_REGISTRY_REPO_ID', repoId);
    vi.stubEnv('SPANNERCG_STABLE_IDS', '1');
    for (const { graph, registry } of Object.values(places)) {
      await (await SpannerStore.create(graph)).close();
      await (await RegistryStore.create(registry)).close();
    }
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(clone);
    writeFileSync(join(clone, 'spannercg.json'), JSON.stringify({ repoId }));
    git('init', '-q');
    const first = write(3), writer = CodeGraph.initSync(root);
    try { expect((await writer.indexAll({ git: { revision: first } })).success).toBe(true); } finally { writer.close(); }

    // Neither an unregistered nor an empty scope may look like an empty graph.
    await expect(attach('segments')).rejects.toThrow(/no SpannerCG graph yet/);
    await publish('rows');
    await publish('segments');

    const rows = await attach('rows'), segments = await attach('segments');
    expect(segments.isAttached()).toBe(true);
    expect(segments.getBackend()).toBe('spanner');
    expect(rows.residentBytes).toBe(0);
    expect(segments.residentBytes).toBeGreaterThan(50_000);
    expect(segments.getProjectNameTokens()).toEqual(rows.getProjectNameTokens());
    expect(await segments.getStats()).toEqual({ ...await rows.getStats(), lastUpdated: expect.any(Number) });
    await expect(segments.sync()).rejects.toThrow(/ATTACHED/);
    await expect(segments.pushToSpanner()).rejects.toThrow(/attached/i);

    const calls: [string, Record<string, unknown>][] = [
      ['spannercg_status', {}], ['spannercg_files', {}], ['spannercg_files', { path: 'src', format: 'flat' }],
      ...['square', 'Circle', 'area', 'Shape', 'nothing here'].flatMap((q): [string, Record<string, unknown>][] => [
        ['spannercg_search', { query: q }], ['spannercg_callers', { symbol: q }], ['spannercg_callees', { symbol: q }],
        ['spannercg_impact', { symbol: q, depth: 3 }], ['spannercg_node', { symbol: q, includeCode: true }],
        ['spannercg_explore', { query: q }]]),
      ['spannercg_search', { query: 'sq', kind: 'function' }],
      ['spannercg_node', { file: 'src/circle.ts' }], ['spannercg_node', { file: 'src/absent.ts' }],
      ['spannercg_explore', { query: 'how does main compute the area of a Circle and Box' }],
    ];
    const compare = async () => {
      const [a, b] = [new ToolHandler(await attach('rows')), new ToolHandler(await attach('segments'))];
      const answers: string[] = [];
      for (const [tool, args] of calls) {
        const [want, got] = [await a.execute(tool, args), await b.execute(tool, args)];
        expect(got, tool + ' ' + JSON.stringify(args)).toEqual(want);
        expect(got.isError, JSON.stringify(got)).toBeFalsy();
        answers.push(got.content[0]!.text);
      }
      return answers.join('\n');
    };
    const answers = await compare();
    expect(answers).toContain('square(this.r) * 3');
    // References already tried without a match wait for nothing.
    expect(answers).not.toContain('Pending resolution');

    const portal = async (cg: CodeGraph) => {
      const store = cg.getAttachedSearchStore();
      const [square] = await store.getNodesByName('square');
      return [await searchSymbol(store, 'square'), await suggestSymbols(store, 'sq'), await popularSymbolHint(store),
        await getFileForViewer(store, 'src/circle.ts', 'square'), await buildSymbolGraph(store, 'square'), square!.id];
    };
    expect(await portal(segments)).toEqual(await portal(rows));

    // The dashboard shows the same figures. Only job times, names of the
    // placement and the order of equal counts may differ.
    const card = async (place: Place) => {
      const data = await collectPortalData({ registry: places[place].registry, project: null, nowMs: Date.now(), repoId });
      const { scale, quality, shape, freshness, unavailable } = data.repos[0]!;
      const sorted = <T,>(rows: T[]) => rows.map(x => JSON.stringify(x)).sort();
      return { scale: { ...scale, filesByLanguage: sorted(scale.filesByLanguage) },
        quality: { ...quality, edgesByProvenance: sorted(quality.edgesByProvenance) },
        shape: { ...shape, nodesByKind: sorted(shape.nodesByKind), edgesByKind: sorted(shape.edgesByKind) },
        unavailable, schema: freshness.schemaVersion, sha: freshness.headShaFull };
    };
    const shown = await card('segments');
    expect.soft(shown).toEqual(await card('rows'));
    expect.soft(shown.scale.nodes).toBe((await rows.getStats()).nodeCount);
    expect.soft(shown.quality.unresolvedRefs).toBeGreaterThan(0);
    // A refresh rechecks the published root, but loads an unchanged graph once.
    const reads = vi.spyOn(SpannerStore.prototype, 'readSegments');
    expect.soft(await card('segments')).toEqual(shown);
    expect.soft(reads).toHaveBeenCalledTimes(1);
    vi.spyOn(SpannerStore.prototype, 'readSegments').mockRejectedValue(Object.assign(Error('denied'), { code: 7 }));
    // An unreadable graph is unavailable. It must not look like an empty one.
    expect.soft(await card('segments')).toMatchObject({ unavailable: true, quality: { unresolvedRefs: null } });
    vi.restoreAllMocks();

    // The registry alone leads an unpinned clone to the same graph.
    vi.stubEnv('SPANNERCG_SPANNER_DATABASE', undefined);
    vi.stubEnv('SPANNERCG_REGISTRY_REPO_ID', undefined);
    clearAttachCaches();
    expect(await keep(await CodeGraph.openForQueries(clone)).getStats()).toEqual({ ...await segments.getStats(), lastUpdated: expect.any(Number) });
    vi.stubEnv('SPANNERCG_REGISTRY_REPO_ID', repoId);
    at('segments');

    // A failure must name its cause. Only the catalog can say that nothing is published.
    const failing = new ToolHandler(null);
    const tools = new RepoRouter(places.segments.registry);
    keep({ close: () => tools.closeAll() });
    failing.setRepoRouter(tools);
    const ask = async () => (await failing.execute('spannercg_search', { query: 'square', repo: repoId })).content[0]!.text;
    const fail = (code: number) => Object.assign(Error('injected ' + code), { code });
    for (const code of [7, 14]) {
      vi.spyOn(RegistryStore.prototype, 'getSegmentHead').mockRejectedValue(fail(code));
      // Nor may it claim a publication that it could not look up.
      expect.soft(await ask()).toContain(`Cannot look up or read segments for "${repoId}": injected ${code}`);
    }
    vi.spyOn(RegistryStore.prototype, 'getSegmentHead').mockRejectedValue(fail(5));
    await expect.soft(CodeGraph.openForQueries(clone)).rejects.toThrow(/no SpannerCG graph yet/);
    vi.restoreAllMocks();
    vi.spyOn(SpannerStore.prototype, 'readSegments').mockResolvedValue(new Map());
    expect.soft(await ask()).toMatch(/Missing graph segment/);
    vi.spyOn(SpannerStore.prototype, 'readSegments').mockRejectedValue(fail(3));
    await expect.soft(CodeGraph.openForQueries(clone)).rejects.toThrow(/injected 3/);
    vi.restoreAllMocks();
    expect(await ask()).toContain('square');
    // Segments carry no SCIP data. A retry cannot find consumers.
    const consumers = (await failing.execute('spannercg_explore', { query: 'square', repo: repoId, includeConsumers: true })).content[0]!.text;
    expect.soft(consumers).toMatch(/segment format, which has no SCIP data/);
    expect.soft(consumers).not.toMatch(/Retry/);

    // A router serves the committed revision, and moves when a later one lands.
    const router = new RepoRouter(places.segments.registry);
    keep({ close: () => router.closeAll() });
    const body = async () => {
      const [repo] = await router.listRepos(true);
      return router.withHandles(async () =>
        (await (await router.open(repo!)).getStoredFileContents(['src/main.ts'])).get('src/main.ts'));
    };
    expect(await body()).toContain('new Circle(3)');
    write(5);
    await publish('segments');
    expect(await body()).toContain('new Circle(5)');
    expect((await segments.getStoredFileContents(['src/main.ts'])).get('src/main.ts')).toContain('new Circle(3)');
    await publish('rows');
    expect(await compare()).toContain('square(this.r) * 5');

    // Without stored source, both must say so instead of guessing.
    write(6);
    for (const place of ['rows', 'segments'] as const) await publish(place, false);
    expect(await compare()).not.toContain('square(this.r) * 6');

    // A pass that was really interrupted must still warn.
    write(7);
    for (const place of ['rows', 'segments'] as const) await publish(place, true, true);
    expect(await compare()).toContain('1 references from an interrupted');
  } finally {
    vi.restoreAllMocks();
    for (const x of open) await x.close();
    vi.unstubAllEnvs();
    clearAttachCaches();
    rmSync(base, { recursive: true, force: true });
  }
}, 120_000);
