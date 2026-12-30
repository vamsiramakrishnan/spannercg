/** Offline Track 7 binding oracle. No external or database service. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict')
const functions=process.env.FUNCTION_TRIAL==='1'
const sha=s=>require('node:crypto').createHash('sha256').update(s).digest('hex')
for(const k of Object.keys(process.env))if(/^SPANNERCG_(SPANNER|REGISTRY)_/.test(k))delete process.env[k]
Object.assign(process.env,{SPANNERCG_STABLE_IDS:'1',SPANNERCG_POSITION_MAPS:'1',SPANNERCG_TELEMETRY:'0',
  SPANNERCG_NO_STORE_WORKER:'1',SPANNERCG_RESOLVE_WORKERS:'0',SPANNERCG_EXTRACTION_CACHE:'1',
  SPANNERCG_INCREMENTAL_RESOLUTION:'1',SPANNERCG_DEMAND:'1',SPANNERCG_SPLIT_EVERY:'0'})
const {TRACK7_CONTROL:CTRL,TRACK7_SRC:CANDIDATE,TRACK7_REPLAY:r,RESULTS:out}=process.env
assert(CTRL && CANDIDATE && CTRL!==CANDIDATE)
const {input,prepare,checkout}=require(r+'/inputs.cjs'), {local,summary}=require(r+'/check.cjs'), plan=input('typescript')
const c=require(CTRL+'/benchmarks/ingestion/track7/oracle.json').fa38120
assert.equal(plan.revs[plan.revs.indexOf(c.to)-1],c.from)
const stable=a=>a.map(row=>JSON.stringify(row)).sort().join('\n')
function count(a,key,limit){
  const m=new Map()
  for(const x of a){const k=key(x);m.set(k,(m.get(k)??0)+1)}
  return Object.fromEntries([...m].sort((a,b)=>b[1]-a[1]).slice(0,limit))
}
function stats(rows) {
  const hits=rows.filter(r=>r[6]!==null)
  return {total:rows.length,positive:hits.length,misses:rows.length-hits.length,digest:sha(stable(rows)),
    files:count(rows,r=>r[0]),positiveFiles:count(hits,r=>r[0]),topNames:count(rows,r=>r[4],12),topPositive:count(hits,r=>r[4],12)}
}
async function trial(clean,dropPrior=false){
  process.env.SPANNERCG_TS_REUSE=clean?'0':'1'
  if(functions) process.env.SPANNERCG_FUNCTIONS=clean||dropPrior?'0':'1'
  const dir=(clean?CTRL:CANDIDATE)+'/dist', {CodeGraph}=require(dir),{GitSource}=require(dir+'/git-source')
  const {TypeScriptCalls}=require(dir+'/resolution/typescript')
  const method = TypeScriptCalls.prototype.call ? 'call' : 'resolve'
  const original=TypeScriptCalls.prototype[method]
  let rows=[],cg
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cg-binding-'))
  TypeScriptCalls.prototype[method]=function(ref){
    const v=original.call(this,ref)
    rows.push([ref.filePath,ref.line,ref.column,ref.fromNodeId,ref.referenceName,ref.referenceKind,v?.targetNodeId??null,v?.resolvedBy??null,v?.confidence??null])
    return v
  }
  const result={}
  try {
    prepare(plan,root)
    for(const [stage,revision] of [['before',c.from],['after',c.to]]) {
      if(clean) checkout(root,revision)
      cg??=CodeGraph.initSync(root)
      const typeScript={config:'packages/typescript/test/tsconfig.json',conditions:['@typescript/source'],declarations:require(r+'/declarations.cjs')()}
      rows=[]
      const options=clean?{typeScript:{...typeScript,source:new GitSource(root,{revision}).compilerSource()}}:{typeScript,git:{revision,paths:plan.patterns}}
      if(clean||stage==='before'){const report=await cg.indexAll(options);assert(report.success&&!report.filesErrored,JSON.stringify(report.errors))}
      else {
        // The function control keeps all develop caches. The older
        // binding-only experiment drops just the inherited IDs.
        if(dropPrior&&!functions) cg.resolver.tsCalls.bindings.clear()
        await cg.sync(options)
      }
      const name=(clean?'clean-':dropPrior?'isolated-':'warm-')+stage
      const detail=stats(rows)
      console.log(name,JSON.stringify(detail))
      fs.writeFileSync(path.join(out,name+'.jsonl'),stable(rows)+'\n')
      assert.deepEqual(summary(local(cg,root)),c[stage].summary)
      if(!clean){
        result.meter={...cg.resolver.tsCalls.stats}
        console.log('binding-meter',name,JSON.stringify(result.meter))
      }
      result[stage]=rows
      if(clean){cg.close();cg=undefined;fs.rmSync(path.join(root,'.spannercg'),{recursive:true,force:true})}
    }
    return result
  } finally {TypeScriptCalls.prototype[method]=original;cg?.close();fs.rmSync(root,{recursive:true,force:true})}
}
async function main(){
  fs.mkdirSync(out,{recursive:true})
  const warm=await trial(false),clean=await trial(true)
  if(functions) assert(warm.meter.skippedCalls>0,'no body reuse')
  const isolated=await trial(false,true)
  assert(stable(isolated.before)===stable(warm.before) && stable(isolated.after)===stable(warm.after))
  if(functions) {
    assert.equal(isolated.meter.skippedCalls,0)
    assert(isolated.meter.inherited>0)
  } else assert.equal(isolated.meter.inherited,0)
  const files=new Set(warm.after.map(r=>r[0]))
  const whole=[...warm.after,...warm.before.filter(r=>!files.has(r[0]))]
  const checked={warm:warm.meter,[functions?'withoutFunctions':'withoutInheritance']:isolated.meter,from:c.from,to:c.to,warmBefore:stats(warm.before),warmAfter:stats(warm.after),cleanBefore:stats(clean.before),cleanAfter:stats(clean.after),wholeAfter:stats(whole)}
  assert.equal(stable(warm.before)===stable(clean.before),true,'parent mismatch')
  assert.equal(stable(warm.after)===stable(clean.after.filter(r=>files.has(r[0]))),true,'changed-file mismatch')
  assert.equal(stable(whole)===stable(clean.after),true,'complete-revision mismatch')
  fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(checked,null,2)+'\n')
  console.log('All comparisons passed')
}
main().catch(e=>{console.error(e);process.exit(1)})
