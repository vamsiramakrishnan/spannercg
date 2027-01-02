/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const DIST = path.resolve(__dirname, '../dist'), CLI = path.join(DIST, 'bin/codegraph.js');
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scg-start-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** Runs the command, and returns the arguments of every Node process it took. */
function run(...args: string[]) {
  const log = path.join(dir, 'log'), spy = path.join(dir, 'spy.cjs');
  fs.writeFileSync(log, '');
  fs.writeFileSync(spy, `require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify([process.execArgv, process.argv.slice(2)]) + '\\n')`);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, USERPROFILE: dir, NODE_OPTIONS: `--require ${JSON.stringify(spy)}`, SPANNERCG_TELEMETRY: '0' };
  for (const k of Object.keys(env)) if (/^SPANNERCG_(WASM|NO_|SPANNER|REGISTRY)|^NODE_NO_WARNINGS$/.test(k)) delete env[k];
  const { stdout, stderr, status } = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  const started = fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l) as [string[], string[]]);
  return { started, stderr, stdout, status };
}

it('starts a second process for a sync only to do the work in it', () => {
  const project = path.join(dir, 'p');
  fs.mkdirSync(project);
  const refused = run('sync', project);
  expect(refused.status).toBe(1);
  expect(refused.started).toHaveLength(1);

  fs.writeFileSync(path.join(project, 'a.ts'), 'export function one() {}\n');
  expect(run('index', project).status).toBe(0);
  fs.writeFileSync(path.join(project, 'a.ts'), 'export function two() {}\n');
  const worked = run('sync', project);
  expect(worked.status, worked.stderr).toBe(0);
  expect(worked.stdout).toContain('1 changed file');
  expect(worked.started.filter(([, args]) => args[0] === 'sync')).toHaveLength(2);
  expect(worked.started[1]).toEqual([expect.arrayContaining(['--liftoff-only']), ['sync', '--no-daemon', project]]);
  expect(worked.stderr).not.toMatch(/Warning/);
}, 60_000);

it('loads no parser and no server to talk to the helper', () => {
  const { stdout } = spawnSync(process.execPath, ['-e', `
    require(${JSON.stringify(path.join(DIST, 'mcp/cli-client.js'))});
    require(${JSON.stringify(path.join(DIST, 'mcp/daemon-spawn.js'))});
    console.log(JSON.stringify(Object.keys(require.cache)))`], { encoding: 'utf8' });
  const loaded = (JSON.parse(stdout) as string[]).map(f => path.basename(f));
  expect(loaded).toContain('cli-client.js');
  for (const heavy of ['engine.js', 'daemon.js', 'tools.js', 'tree-sitter.js', 'web-tree-sitter.cjs', 'tree-sitter.cjs']) expect(loaded).not.toContain(heavy);
});
