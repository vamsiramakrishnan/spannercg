/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#110. */
const {client,instance,reg}=require('./db.cjs'), assert=require('node:assert/strict'),fs=require('node:fs')
const root=process.argv[2]
const database='graph-real'
const groups=['../reads','../search'].map(dir=>require(dir+'/dist/db/spanner-store').SpannerStore)
const {CodeGraph}=require('../main/dist/index')
Object.assign(process.env,{SPANNERCG_NO_STORE_WORKER:'1',SPANNERCG_RESOLVE_WORKERS:'0',SPANNERCG_SPLIT_EVERY:'0'})
async function main(){
 const local=CodeGraph.initSync(root,{config:{include:['src/**/*.ts'],exclude:['**/*.test.ts','**/*.spec.ts']}})
 await local.indexAll()
 assert.equal((await local.getFiles()).length,268)
 const names=local.db.getDb().prepare("SELECT DISTINCT name FROM nodes WHERE kind IN ('function','class','method') ORDER BY name").all().map(x=>x.name)
 assert(names.length>=100)
 Object.assign(process.env,{SPANNERCG_SPANNER_BACKEND:'cloud',SPANNERCG_SPANNER_PROJECT:'local-fleet',SPANNERCG_SPANNER_INSTANCE:'test',SPANNERCG_SPANNER_DATABASE:database})
 delete process.env.SPANNERCG_REGISTRY_REPO_ID
 const pushed=await local.pushToSpanner({storeSource:true})
 assert.equal(pushed.filesPushed,268)
 local.close()
 const output='symbols.jsonl';fs.writeFileSync(output,'')
 let times=[[],[]]
 for(let i=-3;i<100;i++){
   const name=names[Math.floor(Math.max(i,0)*names.length/100)], results=[], ranked=[]
   for (let j of i%2?[1,0]:[0,1]){
     const start=performance.now(), store=groups[j].open({...reg,database})
     const hits=results[j]=await store.findNodesByExactName([name])
     const ms=performance.now()-start, started=Boolean(store.searchShimPromise)
     assert.equal(started,j===0)
     assert(hits.length>0)
     let firstRanked=null
     if(i>=0 && i%5===0){
       const t=performance.now()
       ranked[j]=await store.searchNodes('Hono',{limit:10})
       firstRanked=performance.now()-t
       assert.deepEqual(await store.findNodesByExactName([name]),hits)
     }
     await store.close()
     if(i>=0)times[j].push(ms)
     fs.appendFileSync(output,JSON.stringify({i,variant:j?'candidate':'base',name,ms,started,firstRanked,hits:hits.length})+'\n')
   }
   assert.deepEqual(results[0],results[1])
   if(ranked.length)assert.deepEqual(ranked[0],ranked[1])
   if(i%10===0) console.log(i)
 }
 for (const a of times){a.sort((a,b)=>a-b);console.log('p50 p95 p99 max',a[49],a[94],a[98],a[99])}
}
main().then(()=>client.close()).catch(e=>{console.error(e);process.exit(1)})
