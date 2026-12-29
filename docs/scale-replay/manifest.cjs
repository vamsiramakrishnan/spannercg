/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#110. */
const {client,instance,reg}=require('./db.cjs'), assert=require('node:assert/strict'), path=require('node:path'),fs=require('node:fs')
assert.equal(process.env.SPANNER_EMULATOR_HOST,'127.0.0.1:9010')
Object.assign(process.env,{SPANNERCG_SPANNER_BACKEND:'cloud',SPANNERCG_SPANNER_PROJECT:'local-fleet',
  SPANNERCG_SPANNER_INSTANCE:'test',SPANNERCG_REGISTRY_DATABASE:'catalog',SPANNERCG_SPLIT_EVERY:'0',SPANNERCG_TELEMETRY:'0'})
const root=path.resolve('../stack')
const n=Number(process.argv[2] || 150),files=Number(process.argv[3] || 2000)
const out='manifest.jsonl'
const quant=(a,p)=>a.slice().sort((a,b)=>a-b)[Math.ceil(p*a.length)-1]
const pathOf=i=>'src/f'+String(i).padStart(5,'0')+'.ts'
async function variant(worktree,repo,graphDb){
 await instance.database('catalog').table('repos').update({repo_id:repo, graph_database:graphDb})
 const dist=path.resolve(worktree,'dist'),{CodeGraph}=require(dist+'/index'),{QueryBuilder}=require(dist+'/db/queries')
 const {SpannerStore}=require(dist+'/db/spanner-store'),{RegistryStore}=require(dist+'/registry/registry-store')
 const {computeFingerprint}=require(dist+'/db/spanner-push')
 const {db}=require(dist+'/db/sqlite-adapter').createDatabase(':memory:')
 db.exec(fs.readFileSync(root+'/src/db/schema.sql','utf8'))
 const put=db.prepare("INSERT INTO files(path,content_hash,language,size,modified_at,indexed_at) VALUES(?, 'h', 'typescript', 12, 1, 1)")
 db.transaction(()=>{for(let i=0;i<files;i++)put.run(pathOf(i))})()
 const queries=new QueryBuilder(db)
 const graph=await SpannerStore.create({...reg,database:graphDb}),registry=RegistryStore.open(reg)
 const writer={db:{getDb:()=>db},queries,projectRoot:root,runCarriedScip:false}
 const sample={}
 for(const [cls,method,key] of [[SpannerStore,'getAllFiles','graph'],[SpannerStore,'getFilesByPaths','graph'],[RegistryStore,'getRegistryFiles','registry']]){
   const orig=cls.prototype[method]
   cls.prototype[method]=async function(...args){
     const start=performance.now()
     const rows=await orig.apply(this,args)
     sample[key+'Ms']=performance.now()-start
     sample[key+'Rows']=rows.size??rows.length
     return rows
   }
 }
 async function push(){
   Object.assign(process.env,{SPANNERCG_SPANNER_DATABASE:graphDb,SPANNERCG_REGISTRY_REPO_ID:repo})
   const start=performance.now()
   const result=await CodeGraph.prototype.pushToSpanner.call(writer,{storeSource:false})
   const ms=performance.now()-start
   return {ms,...sample,result}
 }
 assert.equal((await push()).result.filesPushed,files)
 const updates=db.prepare('UPDATE files SET content_hash=? WHERE path=?')
 return {
   async edit(i){
     const file=pathOf(((i+4)*7919)%files)
     updates.run('content'+i,file)
     const {result,...sample}=await push()
     assert.equal(result.filesPushed,1);assert.equal(result.registry.filesPushed,1)
     assert.equal(result.unchanged,files-1);assert.equal(result.registry.unchanged,files-1)
     assert.equal(sample.graphRows,worktree==='../stack'?1:files);assert.equal(sample.registryRows,sample.graphRows)
     return {file,...sample}
   },
   async verify(){
     const all=await graph.getAllFiles(),receipts=await registry.getRegistryFiles(repo)
     assert.equal(all.length,files);assert.equal(receipts.size,files)
     for(const f of all){
       assert.equal(f.contentHash,queries.getFileByPath(f.path).contentHash)
       assert.equal(receipts.get(f.path),computeFingerprint(f.contentHash,f.extractorVersion,f.scipDocHash))
     }
     await writer.spannerStore.close();await graph.close();await registry.close();db.close()
     return all
   }
 }
}
async function main(){
 const variants={base:await variant('../main','org/r49998','manifest-base'),candidate:await variant('../stack','org/r49999','manifest-candidate')}
 const times={base:[],candidate:[]}
 fs.writeFileSync(out,'')
 for(let i=-3;i<n;i++){
   for(const name of i%2 ? ['candidate','base'] : ['base','candidate']){
     const sample=await variants[name].edit(i)
     fs.appendFileSync(out,JSON.stringify({i,name,...sample})+'\n')
     if(i>=0)times[name].push(sample)
   }
   if(i%10===0)console.log(i,times.base.at(-1).ms,times.candidate.at(-1).ms)
 }
 assert.deepEqual(await variants.base.verify(),await variants.candidate.verify())
 console.log('PASS one changed file per push. Complete final graph files, registry receipts and SQLite match; repos=50000 files=',files,'paired reps=',n)
 for(const [name,a] of Object.entries(times)){
  for(const metric of ['ms','graphMs','registryMs']){
   console.log(name,metric,[.5,.95,.99,1].map(p=>quant(a.map(s=>s[metric]),p)))
  }
 }
}
main().then(()=>{client.close();process.exit(0)}).catch(err=>{console.error(err);process.exit(1)})
