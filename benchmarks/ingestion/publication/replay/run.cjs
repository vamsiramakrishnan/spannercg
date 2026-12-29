process.env.SPANNERCG_STABLE_IDS='1'
process.env.SPANNERCG_POSITION_MAPS='1'
let indexing
const threads = require('node:worker_threads')
threads.Worker = class extends threads.Worker {
  constructor(script, opts) {
    super(script,opts)
    if(indexing && opts?.workerData?.dbPath) indexing.walWorkers++
  }
}
require('node:module').syncBuiltinESMExports()
const { input, prepare, checkout } = require('./inputs.cjs')
const { client, instance, reg } = require('./db.cjs')
const { local, published, compare, summary, rows, normalize } = require('./check.cjs')
const fs=require('node:fs'), assert=require('node:assert/strict')
const crypto=require('node:crypto')
const {Database,Table}=require('@google-cloud/spanner')
const {withByteMeter}=require('../scg/dist/db/batch-budget')
const base=require('../frozen/dist/index').CodeGraph, candidate=require('../scg/dist/index').CodeGraph
process.env.SPANNERCG_BATCHWRITE_CONCURRENCY='1'
const catalog=instance.database(reg.database), graph=instance.database('pool-a')
const tmp=fs.mkdtempSync('/tmp/ingest-'), output=process.env.SAMPLES || '../objlogs/final.jsonl'
const now=()=>performance.now()
function readDigest(hits, ids){
  const key=id=>{assert(ids.has(id));return ids.get(id)}
  const rows=hits.map(h=>h.node?[key(h.node.id),{...h.node,updatedAt:undefined},h.score]:[key(h.source),key(h.target),h.kind,h.line,h.column,h.provenance,h.metadata])
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex')
}
// Count SQL and native table reads separately. A map cache miss may use either path.
let sample,probe
for(const [cls,method,key] of [[Database,'run','sql'],[Table,'read','native']]){
  const call=cls.prototype[method]
  cls.prototype[method]=function(...args){
    if(probe)probe[key]++
    return call.apply(this,args)
  }
}
// Wall intervals can overlap. Retain them for attribution without adding
// concurrent calls together or including validation reads outside the push.
function timed(label,fn){
  if(!sample)return fn()
  const s=sample, start=now()
  return fn().finally(()=>s.spans.push([label,start-s.pushStart,now()-start]))
}
const batch=Database.prototype.batchWriteAtLeastOnce
Database.prototype.batchWriteAtLeastOnce=function(groups,...args){
  if(sample){
    const side=this.id.split('/').at(-1)==='catalog'?'registry':'graph'
    sample[side+'Groups']+=groups.length
    sample[side+'Requests']++
  }
  return batch.call(this,groups,...args)
}
// Compare data mutations across both transports. Keep metadata and ledger
// bytes separate so moving a patch into a transaction cannot hide its cost.
const breakdown=['graphBatchBytes','registryBatchBytes','inlineGraphBytes','metadataBytes',
  'registryTxnBytes','graphTransactions','registryTransactions','inlineGraphCommits','transactionAttempts']
for(const dir of ['../scg','../frozen']){
  for(const Store of [require(dir+'/dist/db/spanner-store').SpannerStore,require(dir+'/dist/registry/registry-store').RegistryStore]){
    const method=Store.prototype.rawQuery?'rawQuery':'q'
    const side=Store.prototype.rawQuery?'graph':'registry'
    const batchBytes=Store.prototype.rawQuery?'graphBatchBytes':'registryBatchBytes'
    const write=Store.prototype.batchWrite, read=Store.prototype[method], delta=Store.prototype.patchBundles
    if(delta)Store.prototype.patchBundles=async function(...args){
      const ok=await delta.apply(this,args)
      if(sample)sample.delta=ok?'used':'fallback'
      return ok
    }
    Store.prototype.batchWrite=function(groups,...rest){
      if(sample)for(const g of groups){
        sample.cost[batchBytes]+=this.groupBytes.get(g)??0
        // Count explicit planned rows before retries. Cascades are counted by patch.stats.
        for(const m of g.proto().mutations){
          const [[op,v]]=Object.entries(m)
          if(v.table==='pool_files' && v.columns?.includes('position_map')){
            const index=v.columns.indexOf('position_map')
            for(const row of v.values){
              const map=row.values[index].stringValue
              if(map)sample.mapValues.push(map)
            }
          }
          const k=v.table+'.'+op
          sample.tables[k]=(sample.tables[k]||0)+(op==='delete'?v.keySet.keys.length:v.values.length)
        }
      }
      return timed(side+'.batch',()=>write.call(this,groups,...rest))
    }
    Store.prototype[method]=function(...args){
      if(sample)sample.sqlReads++
      return timed(side+'.query',()=>read.apply(this,args))
    }
  }
}
const transaction=Database.prototype.runTransactionAsync
Database.prototype.runTransactionAsync=function(...args){
  if(!sample)return transaction.apply(this,args)
  const s=sample, registry=this.id.split('/').at(-1)==='catalog', run=args.pop()
  s.transactions++
  s.cost[registry?'registryTransactions':'graphTransactions']++
  return timed(registry?'registry.txn':'graph.txn',()=>transaction.call(this,...args,async txn=>{
    s.cost.transactionAttempts++
    // SDK retries invoke the callback again. Discard the previous attempt's
    // mutations, and count data rows once, only after a successful commit.
    const writes=[], bytes={inlineGraphBytes:0,metadataBytes:0,registryTxnBytes:0}
    const ops={insert:'insert',update:'update',upsert:'insertOrUpdate',deleteRows:'delete',replace:'replace'}
    let bucket,committed=false
    const meter=withByteMeter(txn,n=>bytes[bucket]+=n,{allowInsert:true})
    const result=await run(new Proxy(txn,{get(t,k){
      if(k==='commit')return async(...a)=>{const r=await t.commit(...a);committed=true;return r}
      if(!Object.hasOwn(ops,k))return typeof t[k]==='function'?t[k].bind(t):t[k]
      return (table,rows)=>{
        bucket=registry?'registryTxnBytes':/^(pool_)?project_metadata$/.test(table)?'metadataBytes':'inlineGraphBytes'
        if(bucket==='inlineGraphBytes')writes.push([table,ops[k],Array.isArray(rows)?rows:[rows]])
        return meter[k](table,rows)
      }
    }}))
    if(committed){
      for(const [k,n] of Object.entries(bytes))s.cost[k]+=n
      if(writes.length)s.cost.inlineGraphCommits++
      for(const [table,op,rows] of writes){
        const k=table+'.'+op
        s.tables[k]=(s.tables[k]||0)+rows.length
        if(table==='pool_files')for(const r of rows)if(r.position_map)s.mapValues.push(r.position_map)
      }
    }
    return result
  }))
}
for(const dir of ['../scg','../frozen']){
  const cls=require(dir+'/dist/resolution/typescript').TypeScriptCalls
  const resolve=cls.prototype.resolve
  cls.prototype.resolve=function(...args){
    if(indexing)indexing.compilerCalls++
    return resolve.apply(this,args)
  }
}
const arms=process.env.REVERSE==='1'?['candidate','base']:['base','candidate']
const extended=process.env.EXTENDED==='1'
const count=extended?1000:50000
const order=extended?['typescript']:['kubernetes','typescript','guava','hono','zod','helpers']
const startSlot=count-2*order.length
async function full(cg,opts){
  const r=await cg.indexAll(opts)
  if (!r.success || r.filesErrored) throw Error('indexAll failed '+JSON.stringify(r.errors.slice(0,2)))
}
// On the large insertion, also verify the public hydration and retry APIs from
// a new handle. These reads are outside the timer and do not warm the writer.
async function verifyPositions(reader,rows){
  const paths=rows.files.map(r=>JSON.parse(r)[0])
  const nodes=await reader.getNodesByFilePaths(paths)
  const edges=await reader.getEdgesBySourceFiles(paths)
  const refs=rows.unresolved_refs.map(r=>JSON.parse(r))
  const pending=await reader.getUnresolvedRefs(-1,refs.length+1)
  const failed=refs.filter(r=>r[8]==='failed'&&r[9]!=null)
  const byTail=await reader.getFailedRefsByTails([...new Set(failed.map(r=>r[9]))])
  const equal=(a,b)=>assert.deepEqual(a.map(r=>JSON.stringify(r)).sort(),b.map(r=>JSON.stringify(r)).sort())
  equal(nodes.map(n=>[n.id,n.startLine,n.endLine,n.startColumn,n.endColumn]),
    rows.nodes.map(r=>JSON.parse(r)).map(r=>[r[0],...r.slice(6,10)]))
  equal(edges.map(e=>[e.source,e.target,e.kind,e.line,e.column]),rows.edges.map(r=>JSON.parse(r).slice(0,5)))
  equal(pending.map(r=>[r.fromNodeId,r.referenceName,r.referenceKind,r.line,r.column]),
    refs.filter(r=>r[8]==='pending').map(r=>r.slice(0,5)))
  equal(byTail.map(r=>[r.from_node_id,r.reference_name,r.reference_kind,r.line,r.col]),failed.map(r=>r.slice(0,5)))
  return {nodes:nodes.length,edges:edges.length,pending:pending.length,failed:byTail.length}
}
async function run(){
  const [[{n}]]=await catalog.run({sql:'SELECT COUNT(*) n FROM repos',json:true})
  assert.equal(n,count)
  fs.writeFileSync(output,'');fs.writeFileSync(output+'.reads','')
  const fleet=[]
  for(const [ix,name] of order.entries()){
    const plan=input(name), writers={}, oracle=tmp+'/'+name+'-clean'
    assert.deepEqual(plan.revs,require('./revisions.json')[name])
    if(extended){
      plan.patterns.push('packages/typescript/src/api/async/api.ts','packages/typescript/src/api/sync/api.ts')
      plan.revs=plan.revs.slice(-1)
    }
    console.log('History',name,plan.patterns,plan.revs)
    prepare(plan,oracle)
    for(const [k,arm] of arms.entries()){
      const root=tmp+'/'+name+'-'+arm, repo='org/r'+String(startSlot+2*ix+k).padStart(5,'0')
      prepare(plan,root)
      await catalog.table('repos').update({repo_id:repo,head_sha:null})
      writers[arm]={root,repo}
    }
    fleet.push({ix,name,plan,writers,oracle})
  }
  // Populate every target before timing incremental changes.
  for (const cold of [true,false]) {
   for(const {ix,name,plan,writers,oracle} of fleet){
    for(const [i,sha] of plan.revs.entries()){
      if((i===0)!==cold)continue
      const pair={}
      const typeScript=name==='typescript'?{config:'packages/typescript/test/tsconfig.json',conditions:['@typescript/source']}:undefined
      const options={git:{revision:sha,paths:plan.patterns},typeScript}
      for(const arm of (ix+i)%2 ? [...arms].reverse() : arms){
        const w=writers[arm], {repo,root}=w
        Object.assign(process.env,{SPANNERCG_SPANNER_BACKEND:'cloud',SPANNERCG_SPANNER_PROJECT:reg.gcpProjectId,
          SPANNERCG_SPANNER_INSTANCE:reg.instance,SPANNERCG_SPANNER_DATABASE:'shared:pool-a',
          SPANNERCG_REGISTRY_DATABASE:reg.database,SPANNERCG_REGISTRY_REPO_ID:repo})
        const s=indexing={name,sha,i,arm,repo,transactions:0,walWorkers:0,compilerCalls:0,tables:{},mapValues:[],plannedBytes:0,sqlReads:0,graphGroups:0,registryGroups:0,graphRequests:0,registryRequests:0,delta:'none',mode:i?'sync':'cold'}
        s.cost=Object.fromEntries(breakdown.map(k=>[k,0]))
        const cpu=process.cpuUsage()
        const start=now()
        const opts=options
        if(typeScript)typeScript.declarations=require('./declarations.cjs')()

        const checked=now()
        const cg=w.cg??=(arm==='base'?base:candidate).initSync(root)
        if(!i)await full(cg,opts)
        else {
          try{
            const step=await cg.sync(opts)
            s.sync={checked:step.filesChecked,added:step.filesAdded,removed:step.filesRemoved,modified:step.filesModified}
          }catch(e){
            if(e.code!=='SPANNERCG_REBUILD_REQUIRED')throw e
            cg.clear();await full(cg,opts);s.mode='rebuild'
          }
        }
        const indexed=now()
        indexing=undefined
        s.spans=[];s.pushStart=indexed
        sample=s
        const push=await cg.pushToSpanner({storeSource:true})
        const end=now()
        sample=null
        delete s.pushStart
        const used=process.cpuUsage(cpu)
        s.plannedBytes=s.cost.graphBatchBytes+s.cost.registryBatchBytes+s.cost.inlineGraphBytes
        s.publicationBytes=s.plannedBytes+s.cost.metadataBytes+s.cost.registryTxnBytes
        s.transactionRetries=s.cost.transactionAttempts-s.transactions
        s.mapWrites=s.mapBytes=s.identityWrites=s.runs=0
        for(const map of s.mapValues){
          s.mapBytes+=Buffer.byteLength(map)
          const n=JSON.parse(map).runs.length
          s.runs+=n
          if(n)s.mapWrites++
          else s.identityWrites++
        }
        delete s.mapValues
        Object.assign(s,{cpuMs:(used.user+used.system)/1000,rss:process.memoryUsage.rss(),patch:push.patch})
        const db=cg.db.getDb()
        s.pages=db.pragma('page_count',{simple:true})*db.pragma('page_size',{simple:true})
        s.images=db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='push_images'").get().n?
          db.prepare('SELECT COALESCE(SUM(length(payload)),0) n FROM push_images').get().n:0
        Object.assign(s,{ms:end-start,checkout:checked-start,index:indexed-checked,push:end-indexed,
          git:cg.gitStats,changed:push.filesPushed,deleted:push.filesDeleted,restored:push.edgesRestored,cache:{...cg.orchestrator.cacheStats}})
        console.log(arm,name,sha.slice(0,7),s.mode,Math.round(s.ms),Math.round(s.push),s.changed,s.deleted,s.graphGroups,s.registryGroups,s.delta)
        assert.deepEqual(fs.readdirSync(root).filter(p=>!['.git','.spannercg'].includes(p)),[])
        pair[arm]=s
      }
      checkout(oracle,sha)
      const comparable={}
      for(const [arm,s] of Object.entries(pair)){
        const w=writers[arm], actual=await published(graph,catalog,w.repo,sha,i+2,s)

        if(!extended&&name==='typescript'&&i===1){
          const Store=require((arm==='base'?'../frozen':'../scg')+'/dist/db/spanner-store').SpannerStore
          const reader=Store.open({...reg,database:'shared:pool-a',repoId:w.repo})
          try { s.api=await verifyPositions(reader,actual) } finally { await reader.close() }
        }
        const memory=local(w.cg,w.root)
        const c=(arm==='base'?base:candidate).initSync(oracle)
        const {GitSource}=require(arm==='base'?'../frozen/dist/git-source':'../scg/dist/git-source')
        await full(c,typeScript?{typeScript:{...typeScript,source:new GitSource(oracle,{revision:sha}).compilerSource()}}:{})
        const expected=local(c,oracle)
        c.uninitialize()
        comparable[arm]=normalize(actual)
        s.normalized=summary(comparable[arm])
        s.remote=summary(actual);s.oracle=summary(expected)
        s.transport=compare(actual,memory);s.rebuild=compare(actual,expected)
        s.ok=!Object.keys(s.transport).length&&!Object.keys(s.rebuild).length
        console.log('check',arm,s.ok,'transport',Object.keys(s.transport),'clean',Object.keys(s.rebuild),'files',actual.files.length)
      }
      const cross=compare(comparable.candidate,comparable.base)
      if(Object.keys(cross).length)console.log('cross-arm mismatch',Object.keys(cross))
      for(const s of Object.values(pair))fs.appendFileSync(output,JSON.stringify({...s,cross})+'\n')
    }
    if(!cold){
     const probes=arms.map(arm=>{
      const w=writers[arm]
      const store=w.cg.spannerStore
      const ids=new Map(local(w.cg,w.root).nodes.map(row=>{
        const [id,...fields]=JSON.parse(row)
        return [id,crypto.createHash('sha256').update(JSON.stringify(fields)).digest('hex')]
      }))
      const id=w.cg.db.getDb().prepare("SELECT id,name FROM nodes WHERE kind NOT IN ('file','import') ORDER BY file_path,start_line,start_column,file_path,kind,name LIMIT 1").get()
      assert(id)
      return {arm,ids,queries:{
        exact:()=>store.findNodesByExactName([id.name]),ranked:()=>store.searchNodes(id.name),
        callers:()=>store.getIncomingEdges(id.id),outgoing:()=>store.getOutgoingEdges(id.id)}}
     })
     for(let i=0;i<8;i++){
      for(const {arm,ids,queries} of (ix+i)%2?[...probes].reverse():probes){
        for(const [op,fn] of Object.entries(queries)){
        probe={sql:0,native:0}
        const t=now(), hits=await fn(), elapsed=now()-t
        const calls=probe
        probe=null
        fs.appendFileSync(output+'.reads',JSON.stringify({arm,name,i,op,ms:elapsed,...calls,count:hits.length,
          results:readDigest(hits,ids)})+'\n')
       }
      }
     }
     for(const w of Object.values(writers))w.cg.close()
    }
   }
   if(cold&&!extended){
     const [check]=await rows(graph,'SELECT COUNT(DISTINCT repo_id) n FROM pool_files')
     assert.equal(check.n,50000)
     console.log('Starting incremental replay with',check.n,'populated graphs')
   }
  }
  if(extended){fs.rmSync(tmp,{recursive:true});return}
  const [v]=await rows(graph,'SELECT COUNT(DISTINCT repo_id) n FROM pool_files')
  assert.equal(v.n,50000)
  const [w]=await rows(graph,"SELECT COUNT(*) n FROM pool_nodes WHERE repo_id < 'org/r"+startSlot+"' AND id='same' AND name='greet'")
  assert.equal(w.n,startSlot)
  console.log('Verified',v.n,'populated repositories and',w.n,'neighbor sentinels')
  fs.rmSync(tmp,{recursive:true})
}
run().then(async()=>{await catalog.close();await graph.close();await client.close()}).catch(e=>{console.error(e);process.exit(1)})
