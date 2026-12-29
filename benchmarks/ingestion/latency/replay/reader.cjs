// Paired, warmed API reads after a physical line and column shift.
// Each build gets a distinct repository in one fresh loopback database.
process.env.SPANNERCG_STABLE_IDS='1'
process.env.SPANNERCG_POSITION_MAPS='1'
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const {client,reg}=require('./db.cjs')
const swapped=process.env.SWAP==='1'
const arms=swapped?['candidate','base']:['base','candidate'], repeats=200, fanout=32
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

const queries={
  incoming:s=>s.getIncomingEdges(hub),
  outgoing:s=>s.getOutgoingEdges(hub),
  pending:s=>s.getUnresolvedRefs(-1,128),
  exact:s=>s.findNodesByExactName(['dispatch'],{limit:64}),
  ranked:s=>s.searchNodes('dispatch',{limit:64}),
}

// Verify against the fixture independently of the paired payload digest.
function verify(op,hits,bundle) {
  if(op==='pending'){
    assert.equal(new Set(hits.map(h=>h.refId)).size,bundle.refs.length)
    const payload=hits.map(({seq,refId,...r})=>r)
    assert.deepEqual(payload,bundle.refs)
    return payload
  }
  if(op==='incoming'||op==='outgoing'){
    const key=op==='incoming'?'target':'source'
    const expected=bundle.edges.filter(e=>e[key]===hub)
    for(let i=0;i<expected.length;i+=2) [expected[i],expected[i+1]]=[expected[i+1],expected[i]]
    assert.deepEqual(hits.map(({source,target,kind,line,column})=>({source,target,kind,line,column})),expected)
  }else{
    assert(hits.length>0)
    for(const {node,score} of hits){
      const expected=bundle.nodes.find(n=>n.id===node.id)
      assert(expected && Number.isFinite(score))
      for(const k of ['startLine','endLine','startColumn','endColumn'])assert.equal(node[k],expected[k])
    }
    if(op==='exact')assert.deepEqual(hits.map(h=>h.node.id),bundle.nodes.slice(1).map(n=>n.id))
  }
  return hits
}

// Count SDK calls from the fresh handle separately from steady-state reads.
const {Database,Table}=require('@google-cloud/spanner')
const stores={}
let calls
for(const [cls,method,key] of [[Database,'run','sqlCalls'],[Table,'read','nativeCalls']]){
  const call=cls.prototype[method]
  cls.prototype[method]=function(...args){
    if(calls)calls[key]++
    return call.apply(this,args)
  }
}
async function run(){
  const [,job]=await client.createInstance(reg.instance,{config:'emulator-config',nodes:1,displayName:'Local'})
  await job.promise()
  const before=fixture(0),after=fixture(28)
  const output={repeats,fanout,swapped,patch:{},cold:{},operations:{}}
  const cfg={...reg,database:'shared:pool-reader'}
  const schema=await require('../scg/dist/db/spanner-store').SpannerStore.create({...cfg,repoId:'bench/setup'})
  await schema.close()
  for(const arm of arms){
    const dir=arm==='base'?'../frozen':'../scg'
    const {SpannerStore}=require(dir+'/dist/db/spanner-store')
    const repoId='bench/'+(arm===arms[0]?'base':'candidate')
    const s=stores[arm]=SpannerStore.open({...cfg,repoId})
    await s.storeFileBundles([before])
    assert(await s.hasSearchShim())
    verify('exact',await queries.exact(s),before)
    const stats=output.patch[arm]={base:'journal',beforeRows:0,afterRows:0,upserts:0,relocations:0,
      deletes:0,auxiliary:0,groups:0,estimatedBytes:0}
    assert(await s.patchBundles([after],[],undefined,{prior:[before],removed:[],bodyPaths:[],stats}))
    assert.equal(stats.relocations,0)
    assert.equal(stats.upserts+stats.deletes,0)
    assert.equal(stats.positionMaps,1)
    // Inspect storage directly. The candidate retains the original anchor.
    const [[raw]]=await s.db.run({json:true,params:{repoId,hub},sql:
      'SELECT n.start_line, n.start_column, f.position_map FROM pool_nodes n JOIN pool_files f '+
      'ON n.repo_id=f.repo_id AND n.file_path=f.path WHERE n.repo_id=@repoId AND n.id=@hub'})
    assert(raw.position_map)
    assert.equal(raw.start_line,(1-2**31)*1024)
    assert.equal(raw.start_column,0)
    {
      const map=JSON.parse(raw.position_map)
      assert.equal(map.v,1)
      assert(map.runs.length>0)
      output.runs=map.runs.length
    }
    assert(await s.hasSearchShim())
    verify('exact',await queries.exact(s),after)
    await s.close()
    // Read from a fresh handle, independent of writer-side caches.
    const reader=stores[arm]=SpannerStore.open({...cfg,repoId})
    calls={sqlCalls:0,nativeCalls:0}
    const t=performance.now()
    const hits=await queries.incoming(reader)
    output.cold[arm]={ms:performance.now()-t,...calls}
    assert.equal(calls.sqlCalls,arm==='base'?2:1)
    calls=null
    verify('incoming',hits,after)
    assert(await reader.hasSearchShim())
    const first=await reader.getUnresolvedRefs(-1,17), cursor=first.at(-1)
    const rest=await reader.getUnresolvedRefs(cursor.seq,128,cursor.refId)
    verify('pending',[...first,...rest],after)
  }
  output.fresh=[]
  for(let i=0;i<20;i++)for(const arm of i%2?arms.toReversed():arms){
    const {SpannerStore}=require((arm==='base'?'../frozen':'../scg')+'/dist/db/spanner-store')
    const reader=SpannerStore.open({...cfg,repoId:'bench/'+(arm===arms[0]?'base':'candidate')})
    try{
      calls={sqlCalls:0,nativeCalls:0}
      const t=performance.now(), hits=await queries.incoming(reader)
      output.fresh.push({arm,i,ms:performance.now()-t,...calls})
      assert.equal(calls.sqlCalls,arm==='base'?2:1)
      calls=null
      verify('incoming',hits,after)
    }finally{await reader.close()}
  }
  for(const [op,query] of Object.entries(queries)){
    const result=output.operations[op]={}
    const times={base:[],candidate:[]}
    const counts={base:{sqlCalls:0,nativeCalls:0},candidate:{sqlCalls:0,nativeCalls:0}}
    for(let i=-4;i<repeats;i++){
      for(const arm of i%2?arms.toReversed():arms){
        calls=i<0?null:counts[arm]
        const t=performance.now()
        const hits=await query(stores[arm])
        const elapsed=performance.now()-t
        const payload=verify(op,hits,after)
        const digest=createHash('sha256').update(JSON.stringify(payload)).digest('hex')
        if(!result.sha256)Object.assign(result,{sha256:digest,hits:hits.length})
        assert.equal(digest,result.sha256,op+' payload or ordering changed')
        if(i>=0)times[arm].push(elapsed)
      }
    }
    for(const arm of arms){
      const sorted=times[arm].toSorted((a,b)=>a-b)
      const p=q=>sorted[Math.ceil(q*repeats)-1]
      result[arm]={p50:p(.5),p95:p(.95),p99:p(.99),...counts[arm],ms:times[arm]}
    }
  }
  console.log(JSON.stringify(output))
}
run().catch(err=>{console.error(err);process.exitCode=1}).finally(async()=>{
  for(const store of Object.values(stores))await store.close()
  await client.close()
})
