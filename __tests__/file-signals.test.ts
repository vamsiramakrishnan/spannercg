/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CodeGraph } from '../src';
import type { QueryBuilder } from '../src/db/queries';
import type { SqliteDatabase } from '../src/db/sqlite-adapter';
import { SYNTH_PASSES } from '../src/resolution/callback-synthesizer';
import { SIGNAL, fileSignals } from '../src/resolution/file-signals';
import { stripCommentsForRegex } from '../src/resolution/strip-comments';
import type { ResolutionContext } from '../src/resolution/types';

// What each pass needs to find at least one edge.
const PROJECT: Record<string, string> = {
  'emit.ts': `export function done() {}\nexport function tick() { bus.emit('tick', 1); }\nbus.on('tick', done);\n`,
  'field.ts': `export class Hub {
  cbs = [];
  onUpdate(cb) { this.cbs.push(cb); }
  triggerAll() { for (const c of this.cbs) c(); }
}
export function redraw() {}
export function wire(hub: Hub) {
  hub.onUpdate(redraw);
}\n`,
  'page.tsx': `export function Panel() { return null; }\nexport function Page() { return <div><Panel a={1}/></div>; }\n`,
  'render.tsx': `export class View { render() { return 1; } click() { this.setState({}); } }\n`,
  'registry.ts': `function saveIt() {}\nfunction loadIt() {}
const table = { save: saveIt, load: loadIt };
export function dispatchOne(k) { return table[k]/* by name */(1); }\n`,
  'thunk.ts': `export const first = createAsyncThunk('a', async () => 1);
export const second = createAsyncThunk('b', async (_, { dispatch }) => { dispatch(first()); });\n`,
  'api.ts': `export const api = createApi({ endpoints: (b) => ({ getItems: b.query({ query: () => 'x' }) }) });
export const { useGetItemsQuery } = api;\n`,
  'store.js': `export const useUserStore = defineStore('user', { actions: { rename() {} }, getters: {} });\n`,
  'consumer.js': `function change() { const s = useUserStore(); s.rename(); }\n`,
  'vuex.js': `export default { namespaced: true, mutations: { setUser(s) {} }, actions: { fetchUser({ commit }) { commit/**/('setUser'); } } };
export function go() { store.dispatch('vuex/fetchUser'); }\n`,
  'RNPush.m': `@implementation RNPush\n- (void)fire { [self sendEventWithName:@"pushed" body:nil]; }\n@end\n`,
  'push.ts': `export function onPushed() {}\nexport function listen() { emitter.addListener('pushed', onPushed); }\n`,
  'Main.dfm': 'object Form1: TForm1\nend\n',
  'Main.pas': 'unit Main;\ninterface\nimplementation\nend.\n',
  'tasks.py': '@shared_task\ndef send_mail(x):\n    pass\n\ndef signup():\n    send_mail.delay(1)\n',
  'Events.java': `class Pub { void go() { pub.publishEvent(new MadeEvent(1)); } }
class Sub implements ApplicationListener<MadeEvent> { public void onApplicationEvent(MadeEvent e) {} }\n`,
  'Mediator.cs': `class MadeHandler : IRequestHandler<Made, int> { public int Handle(Made r) { return 1; } }
class Sender { void Go() { _mediator.Send(new Made()); } }\n`,
  'job.rb': 'class MailJob\n  include Sidekiq::Job\n  def perform(x)\n  end\nend\ndef go\n  MailJob.perform_async(1)\nend\n',
  'Listener.php': '<?php\nclass SendMail { public function handle(OrderMade $e) {} }\n',
  'order.php': '<?php\nfunction order() { event(new OrderMade(1)); }\n',
  'beh.erl': '-module(beh).\n-callback start(term()) -> ok.\nrun(Mod) ->\n    Mod:start(1).\n',
  'impl.erl': '-module(impl).\n-behaviour(beh).\n-export([start/1]).\nstart(X) -> X.\n',
  'gin.go': `package gin
type Context struct{}
func (c *Context) Next() { c.handlers[c.index](c) }
func auth(c *Context) {}
func setup(r *Engine) { r.Use(auth) }\n`,
};
const PASSES: Record<string, keyof typeof SIGNAL> = {
  emitterEdges: 'emits', fieldEdges: 'fieldChannel', jsxEdges: 'jsx', registryEdges: 'registry', thunkEdges: 'thunk',
  rtkEdges: 'rtkHook', piniaEdges: 'piniaFactory', vuexEdges: 'vuex', rnEventEdgesList: 'nativeEvent', pascalEdges: 'pascalForm',
  celeryEdges: 'celery', springEdges: 'spring', mediatrEdges: 'mediatrHandler', sidekiqEdges: 'sidekiq', laravelEdges: 'laravelEvent',
  erlangBehaviourEdges: 'erlangCallback', ginEdges: 'ginRoute',
};

describe('file signals', () => {
  let dir: string, graph: CodeGraph, queries: QueryBuilder, db: SqliteDatabase;
  const context = () => (graph as unknown as { resolver: { context: ResolutionContext } }).resolver.context;
  const open = (g: CodeGraph) => {
    graph = g;
    queries = (g as unknown as { queries: QueryBuilder }).queries;
    db = (queries as unknown as { db: SqliteDatabase }).db;
  };
  const signals = () => db.prepare('SELECT path, signals FROM files ORDER BY path').all();

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scg-signals-'));
    for (const [f, text] of Object.entries(PROJECT)) fs.writeFileSync(path.join(dir, f), text);
    open(await CodeGraph.init(dir, { index: false }));
    await graph.indexAll();
  });
  afterEach(() => { graph.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('lead every pass to the edges it finds in all files', async () => {
    const all = context().getAllFiles();
    for (const pass of SYNTH_PASSES) {
      const found = await pass.run(queries, context(), async () => undefined);
      // Of the kind of file the pass is about, all of them.
      const expected = await pass.run(queries, { ...context(), getFilesWithSignal: signal => {
        const kinds = new Set(all.filter(f => fileSignals(f, PROJECT[f]!) & signal).map(f => path.extname(f)));
        return all.filter(f => kinds.has(path.extname(f)));
      } }, async () => undefined);
      expect(found, pass.name).toEqual(expected);
      if (pass.name in PASSES) expect(found, pass.name).not.toEqual([]);
    }
    const seen: string[] = [];
    await SYNTH_PASSES.find(p => p.name === 'emitterEdges')!.run(queries, { ...context(),
      readFile: f => { seen.push(f); return context().readFile(f); } }, async () => undefined);
    expect(new Set(seen)).toEqual(new Set(['emit.ts', 'push.ts']));
  });

  it('name one file for each of them that holds nothing else of the kind', () => {
    for (const signal of Object.values(PASSES)) {
      const files = Object.keys(PROJECT).filter(f => fileSignals(f, PROJECT[f]!) & SIGNAL[signal]);
      expect(files.length, signal).toBeGreaterThan(0);
      expect(files.length, signal).toBeLessThan(4);
    }
  });

  it('follow an edit, and are learned by an index that lacks them', async () => {
    const recorded = signals();
    expect(recorded.every(r => r.signals > 0)).toBe(true);
    fs.appendFileSync(path.join(dir, 'page.tsx'), `export function beep() { bus.emit('beep'); }\n`);
    await graph.sync();
    expect(context().getFilesWithSignal!(SIGNAL.emits)).toEqual(['emit.ts', 'page.tsx']);

    fs.writeFileSync(path.join(dir, 'page.tsx'), PROJECT['page.tsx']!);
    await graph.sync();
    expect(signals()).toEqual(recorded);
    db.exec('UPDATE files SET signals = NULL');
    expect(context().getFilesWithSignal!(SIGNAL.emits)).toEqual(['emit.ts']);
    expect(signals()).toEqual(recorded);
    db.prepare('UPDATE files SET signals = ? WHERE path = ?').run(5, 'emit.ts'); // another version's record
    expect(context().getFilesWithSignal!(SIGNAL.emits)).toEqual(['emit.ts']);
    expect(signals()).toEqual(recorded);
  });

  it('are added to an index of the previous schema', async () => {
    const recorded = signals();
    db.exec('ALTER TABLE files DROP COLUMN signals; DELETE FROM schema_versions WHERE version > 10');
    db.exec("INSERT OR IGNORE INTO schema_versions (version, applied_at, description) VALUES (10, 1, 'previous')");
    graph.close();
    open(await CodeGraph.open(dir));
    expect(signals().every(r => r.signals === null)).toBe(true);
    context().getFilesWithSignal!(SIGNAL.emits);
    expect(signals()).toEqual(recorded);
  });
});

it('blanks C-style comments and nothing else', () => {
  const src = [
    'a /* b', '* c */ d // e', `'// no' + "/* no */" + \`x // no`, '/* no */`; // yes', '"open // no', 'f // yes', `'it\\'s // no' // yes`, '/* open',
  ].join('\n');
  const typescript = stripCommentsForRegex(src, 'typescript');
  expect(typescript).toBe([
    'a     ', '       d     ', `'// no' + "/* no */" + \`x // no`, '/* no */`;       ', '"open // no', 'f       ', `'it\\'s // no'       `, '       ',
  ].join('\n'));
  expect(stripCommentsForRegex(`c = '"'; // x`, 'java')).toBe(`c = '"'; // x`); // a double quote opens a string there
  expect(stripCommentsForRegex('"end\\', 'typescript')).toBe('"end\\');
});
