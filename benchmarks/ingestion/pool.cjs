/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#116. */
// Seed the first 49,988 repositories. Reserve the last 12 for the two arms of six windows.
const {client,instance,reg}=require('./db.cjs')
const assert=require('node:assert/strict')
const {SpannerStore}=require('../frozen/dist/db/spanner-store')
const repo=i=>'org/r'+String(i).padStart(5,'0')
const content=i=>'export function greet() { return '+i+' }'
const filler=process.env.EXTENDED==='1'?0:49988
const file='src/shared.ts'
async function main(){
 const s=await SpannerStore.create({...reg,database:'shared:pool-a',repoId:repo(0)})
 await s.close()
 const db=instance.database('pool-a')
 for(let i=0;i<filler;i+=1000){
  const rows=Array.from({length:Math.min(1000,filler-i)},(_,k)=>({repo_id:repo(i+k),idx:i+k}))
  const files=rows.map(({repo_id,idx})=>({repo_id,path:file,content_hash:require('crypto').createHash('sha256').update(content(idx)).digest('hex')}))
  await db.table('pool_project_metadata').upsert(rows.map(({repo_id})=>({repo_id,key:'schema_version',value:'1',updated_at:1})))
  await db.table('pool_files').upsert(files.map((f,k)=>({...f,language:'typescript',size:content(i+k).length,modified_at:1,indexed_at:1,node_count:1})))
  await db.table('pool_file_contents').upsert(files.map((f,k)=>({...f,content:content(i+k)})))
  await db.table('pool_nodes').upsert(rows.map(({repo_id,idx})=>({repo_id,id:'same',name:'greet',qualified_name:'shared.greet',file_path:file,kind:'function',language:'typescript',start_line:1,end_line:1,start_column:0,end_column:content(idx).length,file_seq:1,updated_at:1})))
  if(i%5000===0)console.log(i,'loaded')
 }
 for(const t of ['project_metadata','files','file_contents','nodes']){
 const [[{n}]]=await db.run({sql:'SELECT count(*) n FROM pool_'+t,json:true})
 assert.equal(n,filler); console.log(t,n)
 }
 // Migrate the existing control pool before any timed writes. Both arms share this schema.
 const [op]=await db.updateSchema('ALTER TABLE pool_files ADD COLUMN position_map STRING(MAX)')
 await op.promise()
 await db.close()
}
main().then(()=>client.close()).catch(e=>{ console.error(e); process.exit(1) })
