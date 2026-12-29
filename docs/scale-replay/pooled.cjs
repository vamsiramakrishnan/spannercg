/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#110. */
// 50,000 thin repository graphs. Every single path and ID collides.
const {client,instance,reg}=require('./db.cjs')
const fs=require('node:fs'),assert=require('node:assert/strict')
const {SpannerStore}=require('../pooled/dist/db/spanner-store')
const {ToolHandler}=require('../pooled/dist/mcp/tools')
const {RepoRouter}=require('../pooled/dist/mcp/repo-router')
const repo=i=>'org/r'+String(i).padStart(5,'0')
const content=i=>'export function greet() { return '+i+' }'
const file='src/shared.ts'
async function main(){
 const s=await SpannerStore.create({...reg,database:'shared:pool-a',repoId:repo(0)})
 await s.close()
 const db=instance.database('pool-a')
 for(let i=0;i<50000;i+=500){
  const rows=Array.from({length:500},(_,k)=>({repo_id:repo(i+k),idx:i+k}))
  const files=rows.map(({repo_id,idx})=>({repo_id,path:file,content_hash:require('crypto').createHash('sha256').update(content(idx)).digest('hex')}))
  await db.table('pool_project_metadata').upsert(rows.map(({repo_id})=>({repo_id,key:'schema_version',value:'1',updated_at:1})))
  await db.table('pool_files').upsert(files.map((f,k)=>({...f,language:'typescript',size:content(i+k).length,modified_at:1,indexed_at:1,node_count:1})))
  await db.table('pool_file_contents').upsert(files.map((f,k)=>({...f,content:content(i+k)})))
  await db.table('pool_nodes').upsert(rows.map(({repo_id,idx})=>({repo_id,id:'same',name:'greet',qualified_name:'shared.greet',file_path:file,kind:'function',language:'typescript',start_line:1,end_line:1,start_column:0,end_column:content(idx).length,file_seq:1,updated_at:1})))
  if(i%5000===0)console.log(i,'loaded')
 }
 for(const t of ['project_metadata','files','file_contents','nodes']){
 const [[{n}]]=await db.run({sql:'SELECT count(*) n FROM pool_'+t,json:true})
 assert.equal(n,50000); console.log(t,n)
 }
 await db.close()
 const r=new RepoRouter(reg), h=new ToolHandler(null); h.setRepoRouter(r)
 const out='pooled.jsonl';fs.writeFileSync(out,'')
 const times=[]
 for(let i=-5;i<200;i++){
   const j=((i+5)*7919)%50000
   const start=performance.now()
   const result=await h.executeReadTool('spannercg_node',{repo:repo(j),file,offset:1,limit:1})
   const ms=performance.now()-start
   const expected='**'+file+'** — 1 lines, 1 symbol · no other indexed file depends on it\n\n1\t'+content(j)
   assert.deepEqual(result,{content:[{type:'text',text:expected}]})
   fs.appendFileSync(out,JSON.stringify({i,repo:repo(j),ms,ok:true})+'\n')
   if(i>=0)times.push(ms)
   if(i%10===0) console.log(i,ms)
 }
 r.closeAll()
 times.sort((a,b)=>a-b)
 console.log('pooled', [.5,.95,.99,1].map(p=>times[Math.ceil(times.length*p)-1]))
}
main().then(()=>client.close()).catch(e=>{console.error(e);process.exit(1)})
