// Run via run.sh. One mapped source owner, two outgoing queries, warm cache.
const assert=require('node:assert/strict')
const fs=require('node:fs'), {createHash}=require('node:crypto')
assert.equal(process.env.SPANNER_EMULATOR_HOST,'127.0.0.1:9015')
const {Spanner}=require('@google-cloud/spanner')
const client=new Spanner({projectId:'local-fleet'})
assert(client.baseUrl?.includes('127.0.0.1')||client.options?.servicePath?.includes('127.0.0.1'))
const reg={backend:'cloud',gcpProjectId:'local-fleet',instance:'test',database:'shared:pool-reader'}
const current=process.env.CANDIDATE_DIR
const candidate=require(current+'/dist/db/spanner-store').SpannerStore
const now=performance.now.bind(performance)
const fanout=32
const filePath='fan.ts', language='typescript', hub='dispatchHub'

function fixture(shift) {
  const nodes=[],edges=[],refs=[]
  const node=(id,name,start,end)=>nodes.push({id,name,kind:'function',filePath,language,
    qualifiedName:id+'.'+name,updatedAt:1,startLine:start+shift,endLine:end+shift,
    startColumn:shift?2:0,endColumn:shift?66:64})
  node(hub,hub,1,fanout+2)
  for(let i=0;i<fanout;i++){
    const id='leaf'+String(i).padStart(2,'0'), start=fanout+3+i*4
    node(id,'dispatch',start,start+3)
    // Publish occurrences in reverse column order. Reads must return physical order.
    for(const col of [24,4]){
      const column=col+(shift?2:0)
      edges.push({source:hub,target:id,kind:'calls',line:i+2+shift,column})
      edges.push({source:id,target:hub,kind:'calls',line:start+1+shift,column})
      refs.push({fromNodeId:id,referenceName:'unbound',referenceKind:'calls',filePath,
        language,line:start+2+shift,column,candidates:['pkg.unbound']})
    }
  }
  refs.push({...refs.at(-1)}) // Exact duplicate still needs its own cursor.
  const file={path:filePath,language,size:8192,contentHash:String(shift),modifiedAt:1,indexedAt:1,nodeCount:nodes.length}
  return {nodes,edges,refs,file}
}

const records=[], before=fixture(0), after=fixture(28)
const digest=data=>createHash('sha256').update(data).digest('hex')
const expected={empty:[]}
for(const [op,key] of [['incoming','target'],['outgoing','source']]){
  expected[op]=after.edges.filter(e=>e[key]===hub)
  for(let i=0;i<expected[op].length;i+=2) [expected[op][i],expected[op][i+1]]=[expected[op][i+1],expected[op][i]]
}
// Observe one serial read at a time. No payloads, metadata or request values
// are captured. All hooks instrument this process only and preserve arguments.
const {ChannelImplementation}=require('@grpc/grpc-js/build/src/channel')
const {Http2SubchannelCall}=require('@grpc/grpc-js/build/src/subchannel-call')
const {ClientReadableStreamImpl}=require('@grpc/grpc-js/build/src/call')
let active
function hook(cls,method,wrapper){
  const original=cls.prototype[method]
  assert.equal(typeof original,'function')
  cls.prototype[method]=function(...args){
    if(active)wrapper(this,...args)
    return original.apply(this,args)
  }
}
hook(ChannelImplementation,'createCall',(_,method)=>{
  if(!method.endsWith('/ExecuteStreamingSql'))return
  active.grpcCalls++
  active.grpc=now()
})
hook(Http2SubchannelCall,'sendMessageWithContext',call=>{
  const sample=active
  if(!sample.grpc)return
  sample.writes++
  const stream=call.http2Stream
  const emit=stream.emit
  stream.emit=function(event,...args){
    // Observe existing stream events without starting flow or adding listeners.
    if(event==='response')sample.headers??=now()
    if(event==='data')sample.firstData??=now()
    return emit.call(this,event,...args)
  }
  sample.write=now()
})
hook(ClientReadableStreamImpl,'push',(_,message)=>{
  if(message===null)active.finish=now()
  else {
    active.firstResult??=now()
    active.results++
  }
})
const boundaries=['start','sdk','grpc','write','headers','firstData','firstResult','finish','sdkReturn','apiReturn']
async function sample(op,i,query,check){
  const cpu=process.threadCpuUsage(), loop=performance.eventLoopUtilization()
  const delay=require('node:perf_hooks').monitorEventLoopDelay({resolution:1})
  delay.enable()
  const r=active={op,i,sqlCalls:0,grpcCalls:0,writes:0,results:0,start:now()}
  const hits=await query()
  r.apiReturn=now()
  active=undefined
  delay.disable()
  const {user,system}=process.threadCpuUsage(cpu)
  const {active:activeMs,idle:idleMs}=performance.eventLoopUtilization(loop)
  check(hits)
  assert.equal(r.sqlCalls,1)
  assert.equal(r.grpcCalls,1)
  assert.equal(r.writes,1)
  assert(r.results>=1)
  const offsets=boundaries.map(key=>r[key]-r.start)
  assert(offsets.every((v,j)=>Number.isFinite(v)&&(!j||v>=offsets[j-1])),JSON.stringify(r))
  if(i>=0)records.push({op,i,results:r.results,msFromStart:offsets,clientCpuMs:(user+system)/1000,
    activeMs,idleMs,maxTickMs:delay.max/1e6})
}
function observe(s,sqlHash){
    const run=s.db.run.bind(s.db)
    s.db.run=async(...args)=>{
      const r=active
      r.sqlCalls++
      assert(args[0].sql.includes('pool_edges'))
      if (sqlHash) assert.equal(digest(args[0].sql),sqlHash)
      r.sdk=now()
      const rows=await run(...args)
      r.sdkReturn=now()
      return rows
    }
}

// Compare the two actual history selectors with the largest warm outliers,
// using the same mapped graph, join-free SQL and an independent replay digest.
async function histories(){
  const {input,prepare}=require('../replay/inputs.cjs')
  const {local}=require('../replay/check.cjs')
  const {CodeGraph}=require(current+'/dist/index')
  const {pushFileSlabs,localSlabContext}=require(current+'/dist/db/spanner-push')
  const control=require('../frozen/dist/db/spanner-store').SpannerStore
  const reads=fs.readFileSync('../objlogs/final.jsonl.reads','utf8').trim().split('\n').map(JSON.parse)
  const probes=[],specs={}, tmp=fs.mkdtempSync('/tmp/scg-reads-')
  const schema=await candidate.create({...reg,repoId:'bench/setup'})
  await schema.close()
  try{
    for(const [name,op] of [['zod','outgoing'],['guava','callers']]){
      const opts={...reg,repoId:'bench/'+name}
      const writer=candidate.open(opts)
      const plan=input(name),root=tmp+'/'+name,revision=plan.revs.at(-1)
      prepare(plan,root)
      const cg=CodeGraph.initSync(root)
      try{
        const result=await cg.indexAll({git:{revision,paths:plan.patterns}})
        assert(result.success&&!result.filesErrored)
        const db=cg.db.getDb(),ctx=localSlabContext(db,cg.queries)
        await pushFileSlabs(db,writer,[...ctx.localByPath.keys()],ctx)
        const {id}=db.prepare("SELECT id FROM nodes WHERE kind NOT IN ('file','import') ORDER BY file_path,start_line,start_column,file_path,kind,name LIMIT 1").get()
        const ids=new Map(local(cg,root).nodes.map(row=>{
          const [id,...fields]=JSON.parse(row)
          return [id,digest(JSON.stringify(fields))]
        }))
        const {results,count}=reads.find(x=>x.name===name&&x.op===op)
        const check=hits=>{
          assert.equal(hits.length,count)
          assert.equal(digest(JSON.stringify(hits.map(h=>[ids.get(h.source),ids.get(h.target),h.kind,h.line,h.column,h.provenance,h.metadata]))),results)
        }
        let sqlHash
        for(const [arm,Store] of [['base',control],['candidate',candidate]]){
          const s=Store.open(opts)
          const query=()=>op==='outgoing'?s.getOutgoingEdges(id):s.getIncomingEdges(id)
          const run=s.db.run.bind(s.db)
          s.db.run=(...args)=>{
            if(args[0].sql.includes('pool_edges'))sqlHash??=digest(args[0].sql)
            return run(...args)
          }
          check(await query())
          s.db.run=run
          observe(s,sqlHash)
          const key=name+'.'+arm
          specs[key]={op,revision,count,results,sqlHash}
          probes.push({s,key,query,check})
        }
      }finally{cg.close();await writer.close()}
    }
    for(let i=-4;i<100;i++)for(const {s,key,query,check} of i%2?probes.toReversed():probes)await sample(key,i,query,check)
    return {specs,control:digest(fs.readFileSync('../frozen/dist/db/spanner-store.js'))}
  }finally{
    for(const {s} of probes)await s.close()
    fs.rmSync(tmp,{recursive:true,force:true})
  }
}

async function main(){
  process.env.SPANNERCG_POSITION_MAPS='1'
  const [,job]=await client.createInstance(reg.instance,{config:'emulator-config',nodes:1,displayName:'Local'})
  await job.promise()
  let cfg
  if(process.env.HISTORY==='1')cfg=await histories()
  else{
  const opts={...reg,repoId:'bench/mapped'}
  const writer=await candidate.create(opts)
  try{
    await writer.storeFileBundles([before])
    const stats={base:'journal',beforeRows:0,afterRows:0,upserts:0,deletes:0,auxiliary:0,groups:0,estimatedBytes:0}
    assert(await writer.patchBundles([after],[],undefined,{prior:[before],removed:[],bodyPaths:[],stats}))
    assert.equal(stats.relocations,0)
    assert.equal(stats.positionMaps,1)
  }finally{await writer.close()}
  process.env.SPANNERCG_POSITION_MAPS='0'
  const s=candidate.open(opts)
  try{
    assert.equal((await s.getOutgoingEdges(hub)).length,64)
    assert.equal(s.positions.get(filePath).length,1)
    observe(s)
    for(let i=-4;i<60;i++)for(const op of i%2?['empty','outgoing']:['outgoing','empty']){
      await sample(op,i,()=>s.getOutgoingEdges(op==='empty'?'noSuchSource':hub),
        hits=>assert.deepEqual(hits.map(({source,target,kind,line,column})=>({source,target,kind,line,column})),expected[op]))
    }
  }finally{await s.close()}
  cfg={fanout,rows:{empty:0,outgoing:64},expectedDigests:Object.fromEntries(['empty','outgoing'].map(k=>[k,digest(JSON.stringify(expected[k]))]))}
  }
  fs.writeFileSync('samples.jsonl',records.map(r=>JSON.stringify(r)).join('\n')+'\n')
  fs.writeFileSync('config.json',JSON.stringify({node:process.version,grpc:require('@grpc/grpc-js/package.json').version,candidate:digest(fs.readFileSync(current+'/dist/db/spanner-store.js')),boundaries,...cfg},null,2)+'\n')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>client.close())
