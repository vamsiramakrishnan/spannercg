/** Compare repeated programmatic verification with one batch in a single Node process. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const impl = require(path.resolve(process.argv[2], 'dist/verification/typescript.js'));
const [label, mode, order] = process.argv.slice(3);
const batches = JSON.parse(fs.readFileSync('work/batches.json','utf8'));
const reference = new Map(JSON.parse(fs.readFileSync('base1.json','utf8')).map(c=>{
  const report = JSON.parse(c.stdout);
  delete report.consumers[0].plan;
  return [c.folder+'/'+c.versions[0],report];
}));
if (order==='reverse') batches.reverse();
const rows=[];
for (const batch of batches) {
  const project = path.join(batch.folder,'consumer');
  const names = batch.runs.map(r=>path.join(batch.folder,r.version));
  const start = performance.now();
  const before = process.cpuUsage();
  const outputs = mode === 'batch' ? impl.verifyChanges(names,[project]) : names.map(n=>impl.verifyChange(n,[project]));
  const cpu = process.cpuUsage(before);
  const elapsed = performance.now()-start;
  assert.equal(outputs.length,names.length);
  for (const [i,report] of outputs.entries()) {
    report.consumers[0].project='consumer';
    assert.deepEqual(JSON.parse(JSON.stringify(report)),reference.get(names[i]));
  }
  rows.push({folder:batch.folder,checks:outputs.length,cpu_ms:(cpu.user+cpu.system)/1000,wall_ms:elapsed});
}
console.log(label,rows.length,'batches',rows.reduce((n,x)=>n+x.checks,0),'checks',
            rows.reduce((n,x)=>n+x.cpu_ms,0),'CPU ms',rows.reduce((n,x)=>n+x.wall_ms,0),'wall ms');
fs.writeFileSync(label+'.json',JSON.stringify(rows,null,2));
