// Serial cells. Warm parent writer, new reader, one clock for all prefixes.
const assert = require('node:assert/strict'), fs = require('node:fs')
const {TRACK7_DEVELOP, TRACK7_REPLAY:r, TRACK7_SRC, FLEET_SIZE, RESULTS, TRACK7_CONTROL} = process.env
const functions = process.env.FUNCTION_TRIAL==='1'
if(functions) assert(TRACK7_CONTROL===TRACK7_DEVELOP && TRACK7_SRC!==TRACK7_CONTROL && process.env.GRAPH_ONLY==='1')
const slots = Number(process.env.SLOTS || 27)
const builds = new Set([TRACK7_SRC,TRACK7_DEVELOP,TRACK7_CONTROL].filter(Boolean))
const {client,instance,reg} = require(r+'/db.cjs')
const catalog = instance.database(reg.database), graph = instance.database('pool-a')
const {Database,Table} = require(r+'/node_modules/@google-cloud/spanner')
let meter
for (const [cls,method,key] of [[Database,'run','sql'],[Table,'read','native'],...[...builds].map(d=>[require(d+'/dist/resolution/typescript').TypeScriptCalls,'resolve','compilerCalls'])]) {
  const fn = cls.prototype[method]
  cls.prototype[method] = function(...args) {
    if (meter) meter[key]++
    if(!meter || !TRACK7_CONTROL || method!=='resolve') return fn.apply(this,args)
    const t=now()
    // The function replay reads the existing counter in all three arms.
    // Asking the compiler for a checker here would defeat lazy resolution.
    if(!functions && meter.compilerCalls===1){
      const checker=this.program.getTypeChecker(), get=checker.getSymbolAtLocation
      checker.getSymbolAtLocation=function(...a){
        if(meter) meter.symbolLookups++
        return get.apply(this,a)
      }
    }
    const answer=fn.apply(this,args)
    meter.resolveMs+=now()-t
    return answer
  }
}
const now = ()=>performance.now()
const startMeter = ()=>meter={sql:0,native:0,compilerCalls:0,...(TRACK7_CONTROL?{symbolLookups:0,resolveMs:0}:{})}
// Record requested keys only. Price them against the verified segment inventory
// after the clock stops, without an extra read on the measured path.
if(functions) for(const dir of builds) {
  const proto=require(dir+'/dist/db/spanner-store').SpannerStore.prototype, read=proto.readSegments
  if (process.env.TRACK8_ARMS) {
    const stage = proto.stageSegments
    proto.stageSegments=async function(objects,keys) {
      const m=meter, t=now()
      try { return await stage.call(this,objects,keys) }
      finally { if(m) m.stageMs=now()-t }
    }
  }
  proto.readSegments=function(keys) {
    meter?.readKeys?.push(keys)
    return read.call(this,keys)
  }
}

const cases = require(process.env.TRACK8_ORACLE || './oracle.json'), {digest} = require('./oracle.cjs')
const tmp = fs.mkdtempSync('/tmp/scg-track7-')
function cell(i) {
  assert(Number.isInteger(i) && i>=0 && i<27)
  const rep = Math.floor(i/9), test = Math.floor(i/3)%3
  const name = Object.keys(cases)[test], c = cases[name]
  const column = (i+rep+test)%3
  const trial = require('./variants.cjs').variant(column)
  const arm = trial.arm || ['rows','segments','demand'][column], demand = arm==='demand'
  // In the binding experiment 'segments' is the prior demand reader on
  // the identical unhinted encoding. Keep the row control on develop.
  const baseline = !!TRACK7_CONTROL && arm==='segments'
  const readerOnDemand = demand || baseline
  const repo = 'org/r'+String(Number(FLEET_SIZE)-slots+i%slots).padStart(5,'0')
  const cfg = {...reg,database:'shared:pool-a',repoId:repo}
  const enable=functions&&demand?'1':'0'
  const configure=()=>Object.assign(process.env,{SPANNERCG_DEMAND:readerOnDemand?'1':'0',SPANNERCG_SPANNER_BACKEND:'cloud',
    SPANNERCG_TS_REUSE:(functions?readerOnDemand:TRACK7_CONTROL&&demand)?'1':'0',
    SPANNERCG_FUNCTIONS:enable, SPANNERCG_FRAGMENTS:enable,...trial.options,
    SPANNERCG_SPANNER_PROJECT:reg.gcpProjectId,SPANNERCG_SPANNER_INSTANCE:reg.instance,
    SPANNERCG_SPANNER_DATABASE:cfg.database,SPANNERCG_REGISTRY_DATABASE:reg.database,SPANNERCG_REGISTRY_REPO_ID:repo})
  const {input,prepare} = require(r+'/inputs.cjs'), plan = input(c.name)
  const {local,published,segmented,summary} = require(r+'/check.cjs')
  const dist = (demand?TRACK7_SRC:baseline?TRACK7_CONTROL:TRACK7_DEVELOP)+'/dist'
  const {CodeGraph,openDemandSnapshot,openSegmentSnapshot} = require(dist)
  const root = tmp+'/'+i
  prepare(plan,root)
  assert.equal(plan.revs[plan.revs.indexOf(c.to)-1],c.from)
  const checkpoints = [1,2,5,10,100]
  const extras = [c.negative,...(c.removed?[c.removed]:[])]
  assert.equal(new Set(c.probes).size,100)
  async function series(reader,start) {
    const answers=[],latencies=[],at={},owners={}
    for(const id of c.probes) {
      const t=now()
      answers.push(await reader.getIncomingEdges(id))
      const end=now()
      latencies.push(end-t)
      if(checkpoints.includes(answers.length)){
        at[answers.length]=end-start
        if(readerOnDemand) owners[answers.length]={...reader.stats}
      }
    }
    return {answers,latencies,at,owners}
  }
  async function check(reader,expected,...lists) {
    for(const list of lists) list.forEach((hits,j)=>assert.deepEqual(digest(hits),expected.answers[c.probes[j]],c.probes[j]))
    for(const id of extras) assert.deepEqual(digest(await reader.getIncomingEdges(id)),expected.answers[id])
  }
  const graphOnly = readerOnDemand && process.env.GRAPH_ONLY==='1'
  const result={i,repo,rep,name,arm,mode:trial.mode,from:c.from,to:c.to,...(graphOnly?{graphOnly}:{}),...(functions?{functions}:{})}
  let cg,prior
  return async function run(parent){
    configure()
    if(parent) cg=CodeGraph.initSync(root)
    console.log('start',i,repo,name,arm)
    const sha=parent?c.from:c.to, expected=parent?c.before:c.after
    const s=result[parent?'parent':'update']={}
    const opts={git:{revision:sha,paths:plan.patterns}}
    s.writer=startMeter()
    const cpu=process.cpuUsage(), start=now()
    if(c.name==='typescript') opts.typeScript={config:'packages/typescript/test/tsconfig.json',
      conditions:['@typescript/source'],declarations:require(r+'/declarations.cjs')()}
    const step=parent?await cg.indexAll(opts):await cg.sync(opts)
    const indexed=now()
    // Ablation on the original v1 encoding. Keep identical Git invalidation.
    if(graphOnly) process.env.SPANNERCG_DEMAND='0'
    const push=await cg.pushToSpanner({storeSource:true,segments:arm!=='rows'})
    const pushed=now()
    if(graphOnly) process.env.SPANNERCG_DEMAND='1'
    s.cold=startMeter()
    if(functions && readerOnDemand) s.cold.readKeys=[]
    const attached=arm==='rows'?await CodeGraph.openAttachedFromConfig(cfg,root):null
    const reader=attached?attached.spannerStore:readerOnDemand?await openDemandSnapshot(parent && process.env.TRACK8_FRESH === "1" ? {...cfg} : cfg,reg,sha):await openSegmentSnapshot(cfg,reg)
    const opened=now()
    const first=await series(reader,start)
    const used=process.cpuUsage(cpu)
    s.hot=startMeter()
    const warm=parent?first:await series(reader,now())
    meter=null
    if(parent) assert(step.success&&!step.filesErrored,JSON.stringify(step.errors))
    else assert(!step.filesErrored)
    assert.equal(readerOnDemand?reader.sha:await reader.getMetadata('indexed_commit_sha'),sha)
    await check(reader,expected,first.answers,warm.answers)
    Object.assign(s,{index:indexed-start,push:pushed-indexed,open:opened-pushed,
      coldFirst:first.at[1]-(pushed-start),at:first.at,owners:first.owners,first:first.latencies,warm:parent?undefined:warm.latencies,
      cpuMs:(used.user+used.system)/1000,rss:process.memoryUsage.rss(),checked:step.filesChecked,
      pushed:push.filesPushed,deleted:push.filesDeleted,git:cg.gitStats,cache:{...cg.orchestrator.cacheStats}})
    if(trial.mode) s.retainedMisses=cg.orchestrator.retainedMisses||0
    if(TRACK7_CONTROL && (functions || demand) && c.name==='typescript'){
      s.bindings={...cg.resolver.tsCalls.stats}
      if(functions) s.writer.symbolLookups=s.bindings.checks
      assert.equal(s.bindings.checks,s.writer.symbolLookups)
    }
    if(!parent && readerOnDemand) {
      if (trial.mode) {
        // Same credentials and placement, fresh session. Outside the ingestion clock.
        const start=now(), fresh=await openDemandSnapshot(cfg,reg,sha)
        const sweep=await series(fresh,start)
        s.session={at:sweep.at,owners:sweep.owners}
        await check(fresh,expected,sweep.answers)
        await fresh.close()
      }
      const t=now()
      const next=await prior.next(sha)
      const retained=await series(next,t)
      s.retained={at:retained.at,owners:retained.owners}
      await check(next,expected,retained.answers)
      await check(prior,c.before,(await series(prior,now())).answers)
      await next.close()
      await prior.close()
    }
    const full=readerOnDemand?await reader.materialize():reader
    s.tables={'pool_graph_segments.insertOrUpdate':push.segments?.inserted}
    const actual=arm==='rows'?await published(graph,catalog,repo,sha,parent?2:3,s)
      :await segmented(graph,catalog,repo,sha,parent?2:3,s,full)
    s.summary=summary(actual)
    assert.deepEqual(s.summary,expected.summary)
    assert.deepEqual(summary(local(cg,root)),expected.summary)
    if(readerOnDemand && process.env.AUDIT_ALL==='1') {
      // Even a warm edge cache re-evaluates the endpoint filter on every request.
      const nodes=full.db.prepare('SELECT id FROM nodes ORDER BY id').all()
      for(const {id} of nodes) for(const direction of ['getIncomingEdges','getOutgoingEdges']) {
        assert.deepEqual(await reader[direction](id),await full[direction](id))
      }
      console.log('complete adjacency',sha,arm,nodes.length*2,'strictly equal')
    }
    if(readerOnDemand) await full.close()
    if(readerOnDemand&&parent) prior=reader
    else if(attached) await attached.close()
    else await reader.close()
    if (trial.mode) console.log('variant',trial.mode,'cache',s.session?.owners?.[1]?.cached||0)
    console.log(parent?'parent':'update',name,arm,Math.round(s.index),Math.round(s.push),Math.round(s.at[1]),Math.round(s.at[100]),'verified')
    if(!parent){
      cg.close()
      prior=cg=null
      fs.writeFileSync(RESULTS+'/'+i+'.json',JSON.stringify(result)+'\n',{flag:'wx'})
    }
  }
}
async function main(){
  const cells=process.argv.slice(2).map(i=>cell(Number(i)))
  for(const run of cells) await run(true)
  if(cells.length===slots){
    const [rows]=await catalog.run({sql:'SELECT COUNT(*) n FROM repos WHERE head_sha IS NOT NULL',json:true})
    assert.equal(rows[0].n,Number(FLEET_SIZE))
    console.log('Populated scopes',rows[0].n)
  }
  for(const run of cells) await run(false)
}
main().finally(async()=>{
  await catalog.close(); await graph.close(); await client.close()
  fs.rmSync(tmp,{recursive:true,force:true})
}).catch(e=>{console.error(e);process.exit(1)})
