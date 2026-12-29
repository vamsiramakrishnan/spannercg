process.env.SPANNERCG_STABLE_IDS='1'
const { input, prepare, checkout } = require('./inputs.cjs')
const { client, instance, reg } = require('./db.cjs')
const { local, published, compare, summary, rows, normalize } = require('./check.cjs')
const fs=require('node:fs'), assert=require('node:assert/strict')
const crypto=require('node:crypto')
const {Database}=require('@google-cloud/spanner')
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
let sample
const batch=Database.prototype.batchWriteAtLeastOnce
Database.prototype.batchWriteAtLeastOnce=function(groups,...args){
  if(sample){
    const side=this.id.split('/').at(-1)==='catalog'?'registry':'graph'
    sample[side+'Groups']+=groups.length
    sample[side+'Requests']++
  }
  return batch.call(this,groups,...args)
}
// Count planned mutation bytes using each implementation's own byte meter.
// These are pre-retry estimates. Requests above are actual SDK calls.
for(const dir of ['../scg','../frozen']){
  for(const Store of [require(dir+'/dist/db/spanner-store').SpannerStore,require(dir+'/dist/registry/registry-store').RegistryStore]){
    const write=Store.prototype.batchWrite, read=Store.prototype.q, delta=Store.prototype.patchBundles
    if(delta)Store.prototype.patchBundles=async function(...args){
      const ok=await delta.apply(this,args)
      if(sample)sample.delta=ok?'used':'fallback'
      return ok
    }
    Store.prototype.batchWrite=function(groups,...rest){
      if(sample)for(const g of groups){
        sample.plannedBytes+=this.groupBytes.get(g)??0
        // Count explicit planned rows before retries. Cascades are counted by patch.stats.
        for(const m of g.proto().mutations){
          const [[op,v]]=Object.entries(m)
          const k=v.table+'.'+op
          sample.tables[k]=(sample.tables[k]||0)+(op==='delete'?v.keySet.keys.length:v.values.length)
        }
      }
      return write.call(this,groups,...rest)
    }
    Store.prototype.q=function(...args){
      if(sample)sample.sqlReads++
      return read.apply(this,args)
    }
  }
}
const arms=['base','candidate']
const extended=process.env.EXTENDED==='1'
const count=extended?1000:50000
const order=extended?['typescript']:['kubernetes','typescript','guava','hono','zod','helpers']
const startSlot=count-2*order.length
async function full(cg,opts){
  const r=await cg.indexAll(opts)
  if (!r.success || r.filesErrored) throw Error('indexAll failed '+JSON.stringify(r.errors.slice(0,2)))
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
        const s={name,sha,i,arm,repo,tables:{},plannedBytes:0,sqlReads:0,graphGroups:0,registryGroups:0,graphRequests:0,registryRequests:0,delta:'none',mode:i?'sync':'cold'}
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
        sample=s
        const push=await cg.pushToSpanner({storeSource:true})
        const end=now()
        sample=null
        const used=process.cpuUsage(cpu)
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
        const w=writers[arm], actual=await published(graph,catalog,w.repo,sha,i+2)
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
        const t=now(), hits=await fn()
        fs.appendFileSync(output+'.reads',JSON.stringify({arm,name,i,op,ms:now()-t,count:hits.length,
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
