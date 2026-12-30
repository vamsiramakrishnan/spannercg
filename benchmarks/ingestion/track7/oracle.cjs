// Oracle inputs are physical Git checkouts, separate from both measured writers.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const assert = require('node:assert/strict'), { createHash } = require('node:crypto')
const hash = s => createHash('sha256').update(s).digest('hex')
function digest(hits) {
  return [hits.length, hash(JSON.stringify(hits.map(h =>
    [h.source,h.target,h.kind,h.line,h.column,h.provenance,h.metadata])))]
}
module.exports = { digest }

async function generate() {
  Object.assign(process.env, {SPANNERCG_STABLE_IDS:'1', SPANNERCG_POSITION_MAPS:'1',
    SPANNERCG_NO_STORE_WORKER:'1', SPANNERCG_TELEMETRY:'0', SPANNERCG_RESOLVE_WORKERS:'0',
    SPANNERCG_SPLIT_EVERY:'0', SPANNERCG_EXTRACTION_CACHE:'1', SPANNERCG_INCREMENTAL_RESOLUTION:'1'})
  const replay = path.resolve(process.env.TRACK7_REPLAY || path.join(__dirname,'../bench/replay'))
  const scg = path.resolve(process.env.TRACK7_DEVELOP || path.join(__dirname,'../scg'))
  const {input,prepare,checkout} = require(replay+'/inputs.cjs')
  const {local,summary} = require(replay+'/check.cjs')
  const {CodeGraph} = require(scg+'/dist'), {GitSource} = require(scg+'/dist/git-source')
  async function clean(plan,revision) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'cg-oracle-'))
    let cg
    try {
      prepare(plan,root)
      checkout(root,revision)
      cg=CodeGraph.initSync(root)
      const options=plan.name==='typescript'?{typeScript:{
        config:'packages/typescript/test/tsconfig.json',conditions:['@typescript/source'],
        declarations:require(replay+'/declarations.cjs')(),
        source:new GitSource(root,{revision}).compilerSource() }}:{}
      const report=await cg.indexAll(options)
      assert(report.success&&!report.filesErrored,JSON.stringify(report.errors))
      const db=cg.db.getDb(), answers={}
      for(const {target} of db.prepare('SELECT DISTINCT target FROM edges ORDER BY target').all()){
        answers[target]=digest(cg.queries.getIncomingEdges(target))
      }
      const empty=process.env.TRACK8_HELD ? db.prepare('SELECT id FROM nodes ORDER BY id').all().map(n=>n.id).filter(id=>!answers[id]) : []
      return {answers,empty,summary:summary(local(cg,root))}
    }finally{
      if(cg) cg.close()
      fs.rmSync(root,{recursive:true,force:true})
    }
  }
  const results={}
  const held = [['zod','a68a1ae'],['guava','957506d'],['kubernetes','61f9bbb']]
  for(const [name,short] of process.env.TRACK8_HELD ? held : [['hono','26084db'],['hono','1821a1c'],['typescript','fa38120']]){
    const plan=input(name)
    assert.deepEqual(plan.revs,require(replay+'/revisions.json')[name])
    const index=plan.revs.findIndex(r=>r.startsWith(short))
    assert(index>0)
    const from=plan.revs[index-1],to=plan.revs[index]
    const a=await clean(plan,from), b=await clean(plan,to)
    const ids=Object.keys(b.answers).sort((x,y)=>b.answers[y][0]-b.answers[x][0] || Buffer.compare(Buffer.from(x),Buffer.from(y)))
    const changed=id=>a.answers[id]?.[1]!==b.answers[id]?.[1]
    // Seed the high-degree probe, mix changed and stable answers, then sample
    // the degree range uniformly. All timed targets have nonempty answers.
    const probes=new Set([ids[0],ids.find(changed),ids.find(id=>!changed(id)),ids.at(-1)])
    probes.delete(undefined)
    const n=Math.min(100,ids.length)
    for(let j=0;j<n&&probes.size<n;j++)probes.add(ids[Math.floor(j*ids.length/n)])
    for(const id of ids)if(probes.size<n)probes.add(id)
    for (const id of b.empty) if (probes.size < 100) probes.add(id)
    if (process.env.TRACK8_HELD) while (probes.size < 100) probes.add('__missing_'+probes.size)
    const negative='__absent_probe__'
    const removed=Object.keys(a.answers).find(id=>!b.answers[id])
    const tested=[...probes,negative,...(removed?[removed]:[])]
    const select=o=>({summary:o.summary,answers:Object.fromEntries(tested.map(id=>[id,o.answers[id]||digest([])]))})
    results[short]={name,from,to,probes:[...probes],negative,removed,before:select(a),after:select(b)}
    console.error(short,from.slice(0,7),'→', to.slice(0,7),'nonempty',ids.length,'changed',ids.filter(changed).length,'chosen',probes.size,'changed chosen',[...probes].filter(changed).length,'largest',b.answers[ids[0]][0])
  }
  return results
}
if(require.main===module)generate().then(r=>fs.writeFileSync(process.env.TRACK8_HELD || path.join(__dirname,'oracle.json'),JSON.stringify(r)+'\n')).catch(e=>{console.error(e);process.exitCode=1})
