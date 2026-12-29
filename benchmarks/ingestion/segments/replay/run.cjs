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
const { local, published, segmented, compare, summary, rows, normalize } = require('./check.cjs')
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
    if(sample)sample.sdk[key]++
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
const smoke=process.env.SMOKE
const count=(extended||smoke)?1000:50000
const order=smoke?smoke.split(','):extended?['typescript']:['kubernetes','typescript','guava','hono','zod','helpers']
const startSlot=count-2*order.length
async function full(cg,opts){
  const r=await cg.indexAll(opts)
  if (!r.success || r.filesErrored) throw Error('indexAll failed '+JSON.stringify(r.errors.slice(0,2)))
}
const {openSegmentSnapshot}=require('../scg/dist/index')
const {SpannerStore}=require('../frozen/dist/db/spanner-store')
async function fresh(w,s){
  const config={...reg,database:'shared:pool-a',repoId:w.repo}
  const id=w.cg.db.getDb().prepare("SELECT target FROM edges GROUP BY target ORDER BY COUNT(*) DESC,target LIMIT 1").get().target
  const ids=new Map(local(w.cg,w.root).nodes.map(row=>{const [id]=JSON.parse(row);return [id,id]}))
  probe={sql:0,native:0}
  const cpu=process.cpuUsage(), start=now()
  const reader=s.arm==='base'?SpannerStore.open(config):await openSegmentSnapshot(config,reg)
  const opened=now()
  const hits=await reader.getIncomingEdges(id)
  const end=now(), used=process.cpuUsage(cpu)
  s.firstRead={ms:end-start,openMs:opened-start,queryMs:end-opened,cpuMs:(used.user+used.system)/1000,...probe,count:hits.length,
    results:readDigest(hits,ids)}
  probe=null
  if(s.arm==='candidate')s.snapshotPages=reader.db.pragma('page_count',{simple:true})*reader.db.pragma('page_size',{simple:true})
  return reader
}
async function verifyPopulation(fleet){
  // A segment slot has no legacy projection. No row slot may publish a segment root.
  const [rowScopes]=await rows(graph,'SELECT COUNT(DISTINCT repo_id) n FROM pool_files')
  const segScopes=await rows(graph,'SELECT DISTINCT repo_id FROM pool_graph_segments')
  const roots=await rows(catalog,'SELECT repo_id FROM repos WHERE segment_root IS NOT NULL')
  const ids=fleet.map(({writers})=>writers.candidate.repo).sort()
  assert.deepEqual(segScopes.map(s=>s.repo_id).sort(),ids)
  assert.deepEqual(roots.map(s=>s.repo_id).sort(),ids)
  for(const table of ['files','project_metadata','nodes','edges','unresolved_refs','file_contents','name_segment_vocab']){
    const [record]=await rows(graph,'SELECT COUNT(*) n FROM pool_'+table+' WHERE repo_id IN UNNEST(@ids)',{ids})
    assert.equal(record.n,0,'unexpected segment projection in '+table)
  }
  assert.equal(rowScopes.n+ids.length,smoke||extended?ids.length*2:count)
  return count
}
async function run(){
  await require("./bootstrap.cjs")(catalog,graph)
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
        const s=indexing={name,sha,i,arm,repo,sdk:{sql:0,native:0},transactions:0,walWorkers:0,compilerCalls:0,tables:{},mapValues:[],plannedBytes:0,sqlReads:0,graphGroups:0,registryGroups:0,graphRequests:0,registryRequests:0,delta:'none',mode:i?'sync':'cold'}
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
        const push=await cg.pushToSpanner(arm==='base'?{storeSource:true}:{storeSource:true,segments:true})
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
        Object.assign(s,{cpuMs:(used.user+used.system)/1000,rss:process.memoryUsage.rss(),patch:push.patch,reply:push.segments})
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
        const w=writers[arm]
        const reader=await fresh(w,s)
        const actual=arm==='base'?await published(graph,catalog,w.repo,sha,i+2,s):await segmented(graph,catalog,w.repo,sha,i+2,s,reader)
        if(i===plan.revs.length-1&&!extended)w.reader=reader
        else await reader.close()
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
    if(!cold&&!extended){
     const probes=arms.map(arm=>{
      const w=writers[arm]
      const store=w.reader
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
     for(let i=-1;i<20;i++){
      for(const {arm,ids,queries} of (ix+i)%2?[...probes].reverse():probes){
        for(const [op,fn] of Object.entries(i<0?{firstExact:queries.exact}:queries)){
        probe={sql:0,native:0}
        const t=now(), hits=await fn(), elapsed=now()-t
        const calls=probe
        probe=null
        fs.appendFileSync(output+'.reads',JSON.stringify({arm,name,i,op,ms:elapsed,...calls,count:hits.length,
          results:readDigest(hits,ids)})+'\n')
       }
      }
     }
     for(const w of Object.values(writers)){await w.reader.close();w.cg.close()}
    }
   }
   if(cold&&!extended&&!smoke){
     console.log('Starting incremental replay with',await verifyPopulation(fleet),'populated graphs')
   }
  }
  if(extended||smoke){
    await verifyPopulation(fleet)
    if(extended)for(const {writers} of fleet)for(const w of Object.values(writers))w.cg.close()
    fs.rmSync(tmp,{recursive:true})
    return
  }
  const v=await verifyPopulation(fleet)
  const [w]=await rows(graph,"SELECT COUNT(*) n FROM pool_nodes WHERE repo_id < 'org/r"+startSlot+"' AND id='same' AND name='greet'")
  assert.equal(w.n,startSlot)
  console.log('Verified',v,'populated repositories and',w.n,'neighbor sentinels')
  fs.rmSync(tmp,{recursive:true})
}
run().then(async()=>{await catalog.close();await graph.close();await client.close()}).catch(e=>{console.error(e);process.exit(1)})
