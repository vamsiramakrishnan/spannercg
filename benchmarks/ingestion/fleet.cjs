const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path')
const {execFileSync}=require('node:child_process')
const {input,prepare}=require('./inputs.cjs'), {published,summary}=require('./check.cjs')
const {client,instance,reg}=require('./db.cjs')
const catalog=instance.database(reg.database), graph=instance.database('pool-a')
const env={...process.env, SPANNERCG_SPANNER_BACKEND:'cloud',SPANNERCG_SPANNER_PROJECT:reg.gcpProjectId,
  SPANNERCG_SPANNER_INSTANCE:reg.instance,SPANNERCG_SPANNER_DATABASE:'shared:pool-a',
  SPANNERCG_REGISTRY_DATABASE:reg.database,SPANNERCG_STABLE_IDS:'1',SPANNERCG_POSITION_MAPS:'1'}
const root=fs.mkdtempSync('/tmp/fleet-bench-')
async function run(){
 const desired=new Map()
 for(const n of [1,3]){
  const jobs=['hono','guava','kubernetes'].map((name,i)=>{
    const p=input(name), job={repoId:'bench/w'+n+'r'+i,root:root+'/'+name+n,revisions:p.revs,paths:p.patterns}
    prepare(p,job.root)
    return job
  })
  const manifest=root+'/jobs.json'
  fs.writeFileSync(manifest,JSON.stringify(jobs))
  const start=performance.now()
  const out=execFileSync(process.execPath,['../scg/scripts/ingest-fleet.cjs',manifest,String(n)],{env,encoding:'utf8',stdio:['ignore','pipe','inherit']})
  const ms=performance.now()-start
  const commits=out.trim().split('\n').filter(row=>row.startsWith('{"repoId"')).map(JSON.parse)
  for(const [i,job] of jobs.entries()){
    assert.deepEqual(commits.filter(c=>c.repoId===job.repoId).map(c=>c.revision),job.revisions)
    const tip=job.revisions.at(-1)
    const digest=summary(await published(graph,catalog,job.repoId,tip,job.revisions.length))
    if(n===1)desired.set(tip,digest)
    else assert.deepEqual(digest,desired.get(tip))
  }
  console.log(JSON.stringify({workers:n,ms,steps:commits.length,commits,final:[...desired]}))
 }
}
run().then(async()=>{await catalog.close();await graph.close();await client.close()}).catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(root,{recursive:true,force:true}))
