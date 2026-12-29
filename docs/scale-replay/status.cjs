/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#110. */
const {reg,client,instance}=require('./db.cjs'),assert=require('node:assert/strict'),fs=require('node:fs')
const {performance}=require('node:perf_hooks')
const {RegistryStore}=require('../status/dist/registry/registry-store')
// --sql reproduces the original keyset query against the identical result set.
const sql=process.argv.includes('--sql'),out=sql?'status-sql.jsonl':(process.env.STATUS_OUTPUT || 'status.jsonl')
if(sql) RegistryStore.prototype.listStatusPage=function(after,limit){
 return this.q('SELECT * FROM repos WHERE repo_id > @after ORDER BY repo_id LIMIT @lim',{after,lim:limit})
}
const {JobLedger,newJobId}=require('../status/dist/registry/job-ledger')
const {encodeStatusSummary}=require('../status/dist/registry/status-summary')
const {collectPortalData}=require('../status/dist/portal/collect')
const {instanceStatusJson}=require('../status/dist/portal/text-status')
const id=i=>'org/r'+String(i).padStart(5,'0'),sha=i=>String(i).padStart(40,'0')
const count=50000,limit=100,db='shared:pool-a',files=i=>1+i%20
const start=Date.now(),stale=i=>i!==0 && i%5===0
const published=i=>start-(stale(i)?20:1)*86400000+i
function summary(i,epoch){
 const stats={nodeCount:10+i,edgeCount:8+i,fileCount:files(i),edgesByKind:{calls:3,references:1},filesByLanguage:{typescript:files(i)}}
 return encodeStatusSummary({prepare:()=>({all:()=>[{n:i%5}]})},stats,epoch,sha(i),db,id(i))
}
async function populate(){
 const catalog=instance.database(reg.database)
 for(let off=1;off<count;off+=1000){
  const rows=Array.from({length:Math.min(1000,count-off)},(_,k)=>off+k)
  await catalog.table('repos').update(rows.map(i=>({repo_id:id(i),status_summary:summary(i,1),status_published_at:new Date(published(i))})))
 }
 await catalog.close()
 // Publish the first row through the real fenced transaction and compare timestamps.
 const store=RegistryStore.open(reg),ledger=new JobLedger(store)
 const job={repoId:id(0),jobId:newJobId(),kind:'index',targetSha:sha(0),artifactCarried:false}
 const claim=await ledger.claim(job)
 assert(claim.claimed && claim.handle.supportsSummary)
 assert(await ledger.transition(claim.handle,'PENDING','PUSH_GRAPH'))
 assert(await ledger.transition(claim.handle,'PUSH_GRAPH','PUSH_REGISTRY'))
 assert(await ledger.commitPoint(claim.handle,{...job,summary:summary(0,claim.handle.epoch)}))
 assert.equal(await ledger.commitPoint(claim.handle,{...job,summary:'stale'}),false)
 const [row]=await store.listStatusPage('',1),[done]=await store.listRecentJobs(job.repoId)
 assert.equal(done.state,'DONE')
 assert.deepEqual(row.status_published_at,done.finished_at)
 assert.equal(row.status_summary,summary(0,claim.handle.epoch))
 await store.close()
 console.log('Fenced publication and timestamp match verified')
 return done.finished_at.getTime()
}
async function main(){
 const first=await populate(),nowMs=Date.now(),times=[]
 let after='',seen=0
 fs.writeFileSync(out,'')
 for(let i=-3;i<count/limit;i++){
  const t=performance.now()
  const data=await collectPortalData({registry:reg,project:reg.gcpProjectId,nowMs,overview:true,limit,after})
  const json=JSON.stringify(instanceStatusJson(data,'test'))
  const ms=performance.now()-t
  const result=JSON.parse(json)
  assert.equal(result.repos.length,limit)
  assert.equal(result.instance.repoCount,limit)
  let totalNodes=0,totalEdges=0,totalFiles=0,old=0
  for(const [offset,r] of result.repos.entries()){
   const j=seen+offset
   assert.deepEqual(r,{repoId:id(j),status:stale(j)?'stale':'healthy',graphDatabase:db,files:files(j),nodes:10+j,edges:8+j,
    compilerVerifiedPct:25*(j%5),languages:['typescript'],headSha:sha(j),indexedAtMs:j?published(j):first})
   totalNodes+=10+j;totalEdges+=8+j;totalFiles+=files(j);old+=Number(stale(j))
  }
  const totals=result.instance
  assert.deepEqual([totals.totalNodes,totals.totalEdges,totals.totalFiles,totals.reposByStatus.healthy,totals.reposByStatus.stale],
    [totalNodes,totalEdges,totalFiles,limit-old,old])
  assert.equal(result.page.nextAfter,seen+limit<count?id(seen+limit-1):null)
  fs.appendFileSync(out,JSON.stringify({i,after,limit,nextAfter:result.page.nextAfter,ms,ok:true})+'\n')
  if(i>=0){times.push(ms);seen+=limit;after=result.page.nextAfter}
  if(i%100===0)console.log(i,ms,seen)
 }
 assert.equal(seen,count);assert.equal(after,null)
 times.sort((a,b)=>a-b)
 console.log('status 500 x 100, verified rows',seen,'p50 p95 p99 max (ms)',[.5,.95,.99,1].map(p=>times[Math.ceil(p*times.length)-1]))
}
main().then(()=>client.close()).catch(e=>{console.error(e);process.exit(1)})
