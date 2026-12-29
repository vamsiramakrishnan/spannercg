/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#110. */
/** Run via bash replay.sh recovery */
const {client,instance,reg} = require('./db.cjs')
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
assert.equal(process.env.SPANNER_EMULATOR_HOST, '127.0.0.1:9010')
Object.assign(process.env,{SPANNERCG_SPANNER_BACKEND:'cloud', SPANNERCG_SPANNER_PROJECT:'local-fleet',
  SPANNERCG_SPANNER_INSTANCE:'test', SPANNERCG_SPANNER_DATABASE:'graph-a',
  SPANNERCG_REGISTRY_DATABASE:'catalog', SPANNERCG_REGISTRY_REPO_ID:'org/manifest',
  SPANNERCG_SPLIT_EVERY:'0', SPANNERCG_TELEMETRY:'0'})
const dist=path.resolve('../stack/dist'), {CodeGraph}=require(dist+'/index')
const {SpannerStore}=require(dist+'/db/spanner-store'), {RegistryStore}=require(dist+'/registry/registry-store')
const {QueryBuilder}=require(dist+'/db/queries'), {db}=require(dist+'/db/sqlite-adapter').createDatabase(':memory:')
const {computeFingerprint}=require(dist+'/db/spanner-push')
const queries=new QueryBuilder(db), repo='org/manifest'
const root = path.resolve('../stack')
db.exec(fs.readFileSync(root+'/src/db/schema.sql','utf8'))
const put=db.prepare("INSERT INTO files(path,content_hash,language,size,modified_at,indexed_at) VALUES(?, 'h', 'typescript', 12, 1, 1)")
for(let i=0;i<64;i++)put.run('f'+i)
db.exec(`
 INSERT INTO nodes (id,kind,name,qualified_name,file_path,language,start_line,end_line,start_column,end_column,updated_at)
 SELECT 'id-'||path,'function',path,path,path,'typescript',1,1,0,4,1 FROM files WHERE path IN ('f2','f3','f4','f6');
 INSERT INTO edges(source,target,kind,line,col) VALUES ('id-f6','id-f2','calls',1,2),('id-f4','id-f2','calls',1,2),('id-f2','id-f3','calls',1,2);
`)
const inventory=[]
let failAtRegistry=false
for(const [cls,method,index] of [[SpannerStore,'getAllFiles',-1],[SpannerStore,'getFilesByPaths',0],[RegistryStore,'getRegistryFiles',1]]){
  const orig=cls.prototype[method]
  cls.prototype[method]=async function(...args){
    const rows=await orig.apply(this,args)
    inventory.push({method,paths:args[index]?.length ?? 'all',rows:rows.size ?? rows.length})
    return rows
  }
}
const old=RegistryStore.prototype.pushFileBundles
RegistryStore.prototype.pushFileBundles=async function(...args){
  if(failAtRegistry)throw Error('intentional registry interruption after graph writes')
  return old.apply(this,args)
}
async function run(){
 const [,op]=await client.createInstance('test',{config:'emulator-config',nodes:1,displayName:'Local'});await op.promise()
 const graph=await SpannerStore.create({...reg,database:'graph-a'}), registry=await RegistryStore.create(reg)
 const writer={db:{getDb:()=>db},queries,projectRoot:root,runCarriedScip:false}
 async function push(stage,count,expectedGraph,expectedRegistry){
  inventory.length=0
  const result=await CodeGraph.prototype.pushToSpanner.call(writer,{storeSource:false})
  console.log(JSON.stringify({stage,inventory:inventory.slice(),result}))
  assert.deepEqual(inventory.map(r=>[r.method,r.paths]),[[count==='all'?'getAllFiles':'getFilesByPaths',count],['getRegistryFiles',count]])
  assert.equal(result.filesPushed,expectedGraph)
  assert.equal(result.registry.filesPushed,expectedRegistry)
  const expectedEdges=db.prepare('SELECT source,target FROM edges ORDER BY source,target').all().map(e=>[e.source,e.target])
  const actualEdges=[]
  for(const source of ['id-f2','id-f4','id-f6']){
    for(const e of await graph.getOutgoingEdges(source))actualEdges.push([e.source,e.target])
  }
  assert.deepEqual(actualEdges,expectedEdges)
  const remoteFiles=await graph.getAllFiles(), receipts=await registry.getRegistryFiles(repo)
  const local=queries.getAllFiles()
  assert.equal(local.length,remoteFiles.length);assert.equal(local.length,receipts.size)
  const docs=new Map(db.prepare('SELECT path,scip_doc_hash FROM files').all().map(r=>[r.path,r.scip_doc_hash]))
  for(const f of remoteFiles){
    assert.equal(queries.getFileByPath(f.path).contentHash,f.contentHash)
    assert.equal(f.scipDocHash??null,docs.get(f.path))
    assert.equal(receipts.get(f.path),computeFingerprint(f.contentHash,f.extractorVersion,f.scipDocHash))
  }
 }
 await push('first','all',64,64)
 await push('no-op',0,0,0)
 db.exec("UPDATE files SET path='moved' WHERE path='f0'; DELETE FROM files WHERE path='f1'; UPDATE files SET content_hash='h2' WHERE path='f2'; UPDATE files SET scip_doc_hash='s' WHERE path='f3'")
 db.exec("INSERT INTO scip_ext_refs(file_path,symbol_full,node_id,edge_kind) VALUES('f3','scip npm pkg 1.2 fn().','id','calls')")
 db.exec("UPDATE edges SET target='id-f3' WHERE source='id-f4'")
 queries.setMetadata('push_dirty_files','["f4"]')
 writer.runCarriedScip=true;queries.setMetadata('scip_corpus_hash','s')
 await push('rename-delete-edit-scip-dirty',6,4,3)
 const [refs]=await instance.database('catalog').run({sql:'SELECT version_ref FROM symbol_refs',json:true})
 assert.equal(refs[0].version_ref,'1.2')
 db.exec("UPDATE files SET content_hash='v3' WHERE path='f5'")
 failAtRegistry=true
 await assert.rejects(()=>CodeGraph.prototype.pushToSpanner.call(writer,{storeSource:false}),/intentional registry interruption/)
 failAtRegistry=false
 await push('registry-recovery','all',0,1)
 await push('no-op-after-recovery',0,0,0)
 await graph.setMetadata('push_manifest_job','foreign-job')
 await push('foreign-checkpoint','all',0,0)
 db.exec("DROP TRIGGER push_update; UPDATE files SET content_hash='v4' WHERE path='f7'")
 await push('lost-journal-trigger','all',1,1)
 await push('no-op-after-journal-recovery',0,0,0)
 const {JobLedger}=require(dist+'/registry/job-ledger')
 const commit=JobLedger.prototype.commitPoint, store=writer.spannerStore, stamp=store.stampMetadataAtomic
 const prevJob=await graph.getMetadata('push_manifest_job')
 let commits=0
 JobLedger.prototype.commitPoint=async function(...args){ commits++;return commit.apply(this,args) }
 store.stampMetadataAtomic=async function(entries,guard){
   await graph.setMetadata(guard.key,'999')
   return stamp.call(store,entries,guard)
 }
 await assert.rejects(()=>CodeGraph.prototype.pushToSpanner.call(writer,{storeSource:false}),/fenced before graph metadata publication/)
 assert.equal(commits,0)
 assert.equal(await graph.getMetadata('push_manifest_job'),prevJob)
 console.log('PASS stolen fence rejected by metadata transaction; no commit attempted and old token retained')
 store.stampMetadataAtomic=stamp
 JobLedger.prototype.commitPoint=commit
 await push('recovery-after-lost-fence','all',0,0)
 console.log('PASS all outgoing edges, file hashes, SCIP hashes, version_ref and registry fingerprints after each publication')
 await writer.spannerStore.close();await graph.close();await registry.close();db.close()
}
run().then(()=>{client.close();process.exit(0)}).catch(err=>{console.error(err);process.exit(1)})
