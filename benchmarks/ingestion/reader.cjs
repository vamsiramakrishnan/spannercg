// Paired, warmed API reads after a physical line and column shift.
// Each build gets a distinct repository in one fresh loopback database.
process.env.SPANNERCG_STABLE_IDS='1'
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

const stores={}, statements={base:0,candidate:0}
async function run(){
  const [,job]=await client.createInstance(reg.instance,{config:'emulator-config',nodes:1,displayName:'Local'})
  await job.promise()
  const before=fixture(0),after=fixture(28)
  const output={repeats,fanout,swapped,patch:{},operations:{}}
  for(const arm of arms){
    const dir=arm==='base'?'../frozen':'../scg'
    const {SpannerStore}=require(dir+'/dist/db/spanner-store')
    const cfg={...reg,database:'shared:pool-reader',repoId:'bench/'+(arm===arms[0]?'base':'candidate')}
    const s=stores[arm]=arm===arms[0]?await SpannerStore.create(cfg):SpannerStore.open(cfg)
    await s.storeFileBundles([before])
    assert(await s.hasSearchShim())
    verify('exact',await queries.exact(s),before)
    const stats=output.patch[arm]={base:'journal',beforeRows:0,afterRows:0,upserts:0,relocations:0,
      deletes:0,auxiliary:0,groups:0,estimatedBytes:0}
    assert(await s.patchBundles([after],[],undefined,{prior:[before],removed:[],bodyPaths:[],stats}))
    if(arm==='candidate')assert.equal(stats.relocations,after.nodes.length+after.edges.length+after.refs.length)
    assert(await s.hasSearchShim())
    const first=await s.getUnresolvedRefs(-1,17), cursor=first.at(-1)
    const rest=await s.getUnresolvedRefs(cursor.seq,128,cursor.refId)
    verify('pending',[...first,...rest],after)
    const q=s.q.bind(s)
    s.q=(...args)=>{ statements[arm]++; return q(...args) }
  }
  for(const [op,query] of Object.entries(queries)){
    const result=output.operations[op]={}
    const times={base:[],candidate:[]}, sql={base:0,candidate:0}
    for(let i=-4;i<repeats;i++){
      for(const arm of i%2?arms.toReversed():arms){
        const count=statements[arm],t=performance.now()
        const hits=await query(stores[arm])
        const elapsed=performance.now()-t
        const payload=verify(op,hits,after)
        const digest=createHash('sha256').update(JSON.stringify(payload)).digest('hex')
        if(!result.sha256)Object.assign(result,{sha256:digest,hits:hits.length})
        assert.equal(digest,result.sha256,op+' payload or ordering changed')
        if(i>=0){ times[arm].push(elapsed);sql[arm]+=statements[arm]-count }
      }
    }
    for(const arm of arms){
      const sorted=times[arm].toSorted((a,b)=>a-b)
      const p=q=>sorted[Math.ceil(q*repeats)-1]
      result[arm]={p50:p(.5),p95:p(.95),p99:p(.99),sqlCalls:sql[arm],ms:times[arm]}
    }
  }
  console.log(JSON.stringify(output))
}
run().catch(err=>{console.error(err);process.exitCode=1}).finally(async()=>{
  for(const store of Object.values(stores))await store.close()
  await client.close()
})
