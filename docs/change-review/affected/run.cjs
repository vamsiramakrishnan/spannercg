const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const base = path.resolve(process.env.BASE_DIST || 'spannercg/dist');
const next = path.resolve(process.env.NEXT_DIST || '../change/dist');
const { CodeGraph } = require(next);
const { affectedTests } = require(next + '/graph/affected.js');
const cases = require('./cases.json');
const maxDepth = 5;
const rounds = Number(process.env.ROUNDS || 10);
const testPatterns = [/\.spec\./, /\.test\./, /\/__tests__\//, /\/tests?\//, /\/e2e\//, /\/spec\//];
const isTest = f => testPatterns.some(p => p.test(f));
// Exact previous algorithm from src/bin/codegraph.ts at 74ada9f, extracted for warm timings.
async function previous(changedFiles, maxDepth, isTestFile, dependents) {
  const affectedTests = new Set(), allDependents = new Set();
  for (const file of changedFiles) {
    if (isTestFile(file)) {
      affectedTests.add(file);
      continue;
    }
    const queue = [{ file, depth: 0 }];
    const visited = new Set();
    visited.add(file);
    while (queue.length > 0) {
      const current = queue.shift();
      if (current.depth >= maxDepth) continue;
      const adjacent = await dependents(current.file);
      for (const dep of adjacent) {
        if (visited.has(dep)) continue;
        visited.add(dep);
        allDependents.add(dep);
        if (isTestFile(dep)) affectedTests.add(dep);
        else queue.push({file: dep, depth: current.depth + 1});
      }
    }
  }
  return { affectedTests: [...affectedTests].sort(), totalDependentsTraversed: allDependents.size };
}
function median(values) {
  const s = values.slice().sort((a,b) => a-b);
  return (s[(s.length-1)>>1] + s[s.length>>1])/2;
}
async function run({repo, key, base: parent, head, files, dir}) {
  const root = path.resolve(dir || 'cases/' + key);
  if (head) assert.equal(execFileSync('git', ['rev-parse','HEAD'], {cwd:root,encoding:'utf8'}).trim(), head);
  function cli(dist) {
    const out = execFileSync(process.execPath, [dist + '/bin/codegraph.js', 'affected', '--path', root, '--stdin', '--json'],
      {input: files.join('\n') + '\n',cwd: root, encoding:'utf8',stdio:['pipe','pipe','inherit']});
    return JSON.parse(out);
  }
  const expected = cli(base);
  assert.deepEqual(expected.changedFiles, files);
  assert.deepEqual(cli(next), expected);
  delete expected.changedFiles;
  const g = await CodeGraph.open(root);
  const stats = await g.getStats();
  try {
    const samples = {previous:[], affectedTests:[]};
    const calls = {};
    const cpuMs = {previous:[],affectedTests:[]};
    for (let k=-1;k<rounds;k++) {
      for (const fn of k%2 ? [affectedTests, previous] : [previous, affectedTests]) {
        let reads = 0;
        const cpu = process.cpuUsage();
        const begin = performance.now();
        const result = await fn(files, maxDepth, isTest, file => {reads++;return g.getFileDependents(file)});
        const ms = performance.now() - begin;
        const used = process.cpuUsage(cpu);
        assert.deepEqual(result, expected);
        if (k<0) calls[fn.name] = reads;
        else {
          assert.equal(reads, calls[fn.name]);
          samples[fn.name].push(ms);
          cpuMs[fn.name].push((used.user+used.system)/1000);
        }
      }
    }
    const before = median(samples.previous), after = median(samples.affectedTests);
    const row = {repo, key, parent, head, files:files.length, stats:{files:stats.fileCount, nodes:stats.nodeCount, edges:stats.edgeCount},
      tests: expected.affectedTests.length, dependents: expected.totalDependentsTraversed,
      hash: createHash('sha256').update(JSON.stringify(expected)).digest('hex'),
      before, after, speedup: before / after, calls, samples, cpuMs};
    console.log(JSON.stringify(row));
  } finally { g.close() }
}
(async()=>{
 if (process.env.SYNTHETIC) {
   for(const key of ['overlap','islands']){
     await run({key,repo:'synthetic',dir:'cases/'+key,files:Array.from({length:256}, (_,i) => 'lib'+i+'.ts')})
   }
 } else {
   for (const row of cases) if (process.argv.length<3 || process.argv.slice(2).includes(row.key)) await run(row);
 }
})();
