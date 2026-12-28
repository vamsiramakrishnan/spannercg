/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#110. */
const {reg,client,instance}=require('./db.cjs'), assert=require('node:assert/strict')
const fs=require('node:fs'), path=require('node:path'), {performance}=require('node:perf_hooks')
Object.assign(process.env,{SPANNERCG_NO_STORE_WORKER:'1',SPANNERCG_RESOLVE_WORKERS:'0',SPANNERCG_SPLIT_EVERY:'0'})
const {CodeGraph}=require('../main/dist/index')
const output='reads.jsonl'
const root=process.argv[2], repo='org/r49999'
const counters=[]
const variants=['../main/dist','../reads/dist'].map(dir=>{
 const counts={}; counters.push(counts)
 for(const [mod,klass,methods] of [['/registry/registry-store','RegistryStore',['getRepo','listRepos']],['/db/spanner-store','SpannerStore',['getAllFiles','getFileByPath','startSearchShim']]]){
   const proto=require(dir+mod)[klass].prototype
   for (const key of methods){const old=proto[key]; counts[key]=0; proto[key]=function(...args){counts[key]++;return old.apply(this,args)}}
 }
 const {RepoRouter}=require(dir+'/mcp/repo-router'), {ToolHandler}=require(dir+'/mcp/tools')
 return ()=>{ const router=new RepoRouter(reg),handler=new ToolHandler(null)
   handler.setRepoRouter(router)
   return {run:args=>handler.execute('spannercg_node',{repo,...args}),close:()=>router.closeAll()}
 }
})
async function main(){
 const local=CodeGraph.initSync(root,{config:{include:['src/**/*.ts'],exclude:['**/*.test.ts','**/*.spec.ts']}})
 const indexed=await local.indexAll()
 console.log('indexed',indexed.filesIndexed,await local.getStats())
 const files=(await local.getFiles()).map(r=>r.path).sort();assert.equal(files.length,268)
 Object.assign(process.env,{SPANNERCG_SPANNER_BACKEND:'cloud',SPANNERCG_SPANNER_PROJECT:'local-fleet',SPANNERCG_SPANNER_INSTANCE:'test',SPANNERCG_SPANNER_DATABASE:'graph-real'})
 delete process.env.SPANNERCG_REGISTRY_REPO_ID
 const pushed=await local.pushToSpanner({storeSource:true})
 console.log('pushed',pushed.filesPushed)
 assert(pushed.filesPushed>10)
 local.close()
 const db=instance.database('catalog')
 await db.table('repos').update({repo_id:repo,graph_database:'graph-real',head_sha:'e04b4f2fd72bf9f91b124ad6d422bc7eee39a074'})
 await db.close()
 fs.writeFileSync(output,'')
 for(const mode of ['cold','warm']){
  const n=mode==='cold'?5:files.length
  const handlers=variants.map(v=>v()),times=[[],[]]
  for(let i=-3;i<n;i++){
   const file=files[(Math.max(i,0)*73)%files.length]
   const lines=fs.readFileSync(path.join(root,file),'utf8').split('\n')
   const offset=1,args={file,offset,limit:5}
   const result=[]
   for(const k of i%2?[0,1]:[1,0]){
    const before={...counters[k]}
    const start=performance.now()
    const handler=mode==='warm'?handlers[k]:variants[k]()
    const r=await handler.run(args)
    const ms=performance.now()-start
    if(mode==='cold')handler.close()
    if(i===-3) console.log('warmup',k,file)
    const expected=lines.slice(offset-1,offset+4).map((s,j)=>(offset+j)+'\t'+s).join('\n')
    assert(!r.isError&&r.content[0].text.includes(expected),JSON.stringify({i,expected,r}))
    result[k]=r
    const calls=Object.fromEntries(Object.entries(before).map(([m,v])=>[m,counters[k][m]-v]))
    if(i>=0)times[k].push(ms)
    fs.appendFileSync(output,JSON.stringify({i,mode,offset,file,calls,variant:k?'candidate':'base',ms,ok:true})+'\n')
   }
   assert.deepEqual(...result)
   if (i===0) console.log('counts',counters)
   if(i%20===0)console.log(mode,i,...times.map(t=>t.at(-1)))
  }
  for(const [k,t] of times.entries()) { t.sort((a,b)=>a-b); console.log(mode,k,[.5,.95,.99,1].map(p=>t[Math.ceil(p*t.length)-1])) }
  handlers.forEach(h=>h.close())
 }
}
main().then(()=>client.close()).catch(e=>{console.error(e);process.exit(1)})
