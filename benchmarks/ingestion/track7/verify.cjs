// Run before setup and again after replay. Compare ordered neighboring contents byte-for-byte.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const path = require('node:path')
const fs = require('node:fs')
const root = path.resolve(process.env.DEVELOP_DIR || path.join(__dirname,fs.existsSync(path.join(__dirname,'../scg/dist'))?'../scg':'../../..'))
const {client,instance} = require(root+'/benchmarks/ingestion/segments/replay/db.cjs')
const catalog = instance.database('catalog'), graph = instance.database('pool-a')
const before = process.argv[2] === 'before'
const manifest = process.env.NEIGHBOR_MANIFEST || path.join(__dirname,'neighbors.json')
const slots=Number(process.env.SLOTS || 27)
const floor = Number(process.env.FLEET_SIZE || 50000) - slots
const repo = i => 'org/r'+String(i).padStart(5,'0')
const targets = Array.from({length:slots},(_,i)=>repo(floor+i))
const rows = async (db,sql) => (await db.run({sql,json:true}))[0]
async function main(){
  const threshold = "'"+repo(floor)+"'"
  const result = {}
  for(const [db,tables] of [[catalog,['repos']],[graph,['pool_project_metadata','pool_files','pool_file_contents','pool_nodes']]]){
    for(const table of tables){
      const hash = crypto.createHash('sha256')
      let n=0
      for await(const row of db.runStream({sql:'SELECT * FROM '+table+' WHERE repo_id < '+threshold+' ORDER BY repo_id',json:true})){
        assert.equal(row.repo_id,repo(n++))
        if(table==='pool_nodes') assert(row.id==='same' && row.name==='greet')
        hash.update(JSON.stringify(row)+'\n')
      }
      assert.equal(n,floor)
      result[table]={n,digest:hash.digest('hex')}
    }
  }
  for(const [db,tables] of [[catalog,['registry_files','symbol_defs','symbol_refs','index_jobs','job_planned_files','job_events']],[graph,['pool_graph_segments','pool_edges','pool_unresolved_refs','pool_name_segment_vocab','pool_schema_versions']]]){
    for(const table of tables) assert.equal((await rows(db,'SELECT COUNT(*) n FROM '+table+' WHERE repo_id < '+threshold))[0].n,0,table)
  }
  const scope = ' WHERE repo_id >= '+threshold+' ORDER BY repo_id'
  const targetsStatus = await rows(catalog,'SELECT repo_id,head_sha,segment_root,writer_epoch,active_job_id FROM repos'+scope)
  assert.deepEqual(targetsStatus.map(r=>r.repo_id),targets)
  const fileIds=(await rows(graph,'SELECT DISTINCT repo_id FROM pool_files'+scope)).map(x=>x.repo_id)
  const segIds=(await rows(graph,'SELECT DISTINCT repo_id FROM pool_graph_segments'+scope)).map(x=>x.repo_id)
  assert.deepEqual(segIds,targetsStatus.filter(r=>r.segment_root).map(r=>r.repo_id))
  assert.deepEqual([...fileIds,...segIds].sort(),before?[]:targets)
  if(!before) {
    const arms = process.env.TRACK8_ARMS?.split(',')
    const count = arms && !arms.includes('rows') ? 0 : slots/3
    assert.equal(fileIds.length,count)
    assert.equal(segIds.length,slots-count)
  }
  for(const r of targetsStatus){
    assert.equal(r.active_job_id,null)
    assert(before?r.head_sha===null && r.writer_epoch===1:r.head_sha && r.writer_epoch>1)
  }
  if(before) fs.writeFileSync(manifest,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  else assert.deepEqual(result,JSON.parse(fs.readFileSync(manifest,'utf8')))
  console.log(JSON.stringify({neighbors:result,targets:targetsStatus,scopes:floor+fileIds.length+segIds.length},null,2))
}
main().finally(async()=>{await catalog.close();await graph.close();await client.close()}).catch(e=>{console.error(e);process.exitCode=1})
