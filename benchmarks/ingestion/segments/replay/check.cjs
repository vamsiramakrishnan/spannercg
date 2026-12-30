const assert = require('node:assert/strict')
const fs = require('node:fs')
const {createHash} = require('node:crypto')
const {clampIndexedString:clamp} = require('../frozen/dist/db/spanner-store')
const hash = x=>createHash('sha256').update(x).digest('hex')
const nodes='id, kind, name, qualified_name, file_path, language, start_line, end_line, start_column, end_column, docstring, signature, visibility, is_exported, is_async, is_static, is_abstract, decorators, type_parameters, return_type'
const refs='from_node_id, reference_name, reference_kind, line, col, candidates, file_path, language, status, name_tail'
const files='path, content_hash, language, size, node_count, errors, scip_doc_hash'
const schema={
  nodes:[nodes+', file_seq',nodes+', ROW_NUMBER() OVER (PARTITION BY file_path ORDER BY rowid)-1 AS file_seq FROM nodes'],
  edges:['id, target, kind, line, col, provenance, metadata, source_file_path',
    'e.source AS id, e.target, e.kind, e.line, e.col, e.provenance, e.metadata, n.file_path AS source_file_path FROM edges e JOIN nodes n ON n.id=e.source'],
  unresolved_refs:[refs,refs+' FROM unresolved_refs'], files:[files,files+' FROM files'],
  file_contents:['path, content_hash, content'], registry_files:['file_path, fingerprint'],
}
function canon(rows,columns) {
  const names=columns.split(', ')
  return rows.map(r=>JSON.stringify(names.map(k=>{
    const v=r[k]
    if(v===undefined)throw Error('Missing column '+k)
    return typeof v==='boolean'? Number(v):v
  }))).sort()
}
function local(cg,root){
  // The control and candidate can use different storage format versions.
  const {computeFingerprint,extractorVersion}=cg instanceof require('../frozen/dist/index').CodeGraph
    ? require('../frozen/dist/db/spanner-push') : require('../scg/dist/db/spanner-push')
  const db=cg.db.getDb(), out={}
  for(const [key,[columns,sql]] of Object.entries(schema)){
    if(!sql) continue
    const rows=db.prepare('SELECT '+sql).all()
    if(key==='nodes')for(const r of rows){r.name=clamp(r.name);r.qualified_name=clamp(r.qualified_name,4000);r.file_path=clamp(r.file_path)}
    if(key==='unresolved_refs')for(const r of rows){r.reference_name=clamp(r.reference_name);r.file_path=clamp(r.file_path);r.name_tail=clamp(r.name_tail)}
    if(key==='files'){
      out.file_contents=canon(rows.map(r=>({path:r.path,content_hash:r.content_hash,content:hash(cg.snapshot ? cg.snapshot.file(r.path).content : fs.readFileSync(root+'/'+r.path,'utf8'))})),schema.file_contents[0])
      out.registry_files=canon(rows.map(r=>({file_path:r.path,fingerprint:computeFingerprint(r.content_hash,extractorVersion(),r.scip_doc_hash)})),schema.registry_files[0])
    }
    out[key]=canon(rows,columns)
  }
  return out
}
const rows=async (db,sql,params={})=>(await db.run({sql,params,json:true}))[0]
// Decode the wire format independently of the candidate's map implementation and caches.
// Compare every reconstructed location with both SQLite and a clean physical checkout.
async function published(graph,catalog,repo,sha,epoch,stats={}){
  const out={}, maps=new Map()
  stats.taggedSites=stats.mappedSites=0
  for(const {path,position_map} of await rows(graph,'SELECT path, position_map FROM pool_files WHERE repo_id=@repo',{repo})){
    if(!position_map) continue
    const {v,runs}=JSON.parse(position_map)
    assert.equal(v,1)
    for(const [i,run] of runs.entries()){
      assert(run.length===3 && run.every(Number.isSafeInteger))
      if(i)assert(runs[i-1][0]<run[0])
    }
    maps.set(path,runs)
  }
  function point(r,runs,line,col){
    if(r[line]==null||r[line]>=-2147483648)return false
    assert(runs,'Tagged coordinate without a published map')
    const stored=r[line], run=runs.findLast(([start])=>start<=stored)
    r[line]=run?run[1]+(stored-run[0])/1024:stored/1024+2147483648
    if(run&&r[col]!=null)r[col]+=run[2]
    assert(Number.isSafeInteger(r[line])&&r[line]>=0,'Invalid reconstructed line')
    return !!run
  }
  for(const [key,[columns]] of Object.entries(schema)){
    const registry=key==='registry_files'
    const records=await rows(registry?catalog:graph,'SELECT '+columns+' FROM '+(registry?'':'pool_')+key+' WHERE repo_id=@repo',{repo})
    if(key==='file_contents')for(const r of records) r.content=hash(r.content)
    for(const r of records){
      const runs=maps.get(key==='edges'?r.source_file_path:r.file_path)
      if(key==='nodes'){
        if(r.start_line < -2147483648||r.end_line < -2147483648)stats.taggedSites++
        const start=point(r,runs,'start_line','start_column')
        const end=point(r,runs,'end_line','end_column')
        if(start||end)stats.mappedSites++
      }else if(key==='edges'||key==='unresolved_refs'){
        if(r.line < -2147483648)stats.taggedSites++
        if(point(r,runs,'line','col'))stats.mappedSites++
      }
    }
    out[key]=canon(records,columns)
  }
  const [r]=await rows(catalog,'SELECT writer_epoch,head_sha,active_job_id FROM repos WHERE repo_id=@repo',{repo})
  assert.deepEqual([r.writer_epoch,r.head_sha,r.active_job_id],[epoch,sha,null])
  const [job]=await rows(catalog,'SELECT job_id,state,target_sha,epoch FROM index_jobs WHERE repo_id=@repo ORDER BY epoch DESC LIMIT 1',{repo})
  assert.deepEqual([job.state,job.target_sha,job.epoch],['DONE',sha,epoch])
  const meta=await rows(graph,'SELECT key,value FROM pool_project_metadata WHERE repo_id=@repo',{repo})
  const m=Object.fromEntries(meta.map(r=>[r.key,r.value]))
  assert.deepEqual([m.push_manifest_job,m.indexed_commit_sha,m['writer_epoch:'+repo],m.store_source],[job.job_id,sha,String(epoch),'1'])
  return out
}
function compare(actual,expected){
  const diff={}
  for(const k of Object.keys(schema)){
    const a=actual[k], b=expected[k]
    let i=0,j=0,extra=0,missing=0,firstExtra,firstMissing
    while(i<a.length||j<b.length){
      if(a[i]===b[j]){i++;j++;continue}
      if(j===b.length||a[i]<b[j]){extra++;if(!firstExtra)firstExtra=a[i];i++}
      else{missing++;if(!firstMissing)firstMissing=b[j];j++}
    }
    if(extra||missing)diff[k]={extra,missing,firstExtra:firstExtra?.slice(0,320),firstMissing:firstMissing?.slice(0,320)}
  }
  return diff
}
// Compare independent identity schemes through full declaration coordinates.
// Fail on a dangling endpoint or an identity collision. Check the versioned
// receipt separately against the live graph on each arm.
function normalize(o){
  const ids=new Map(),out={...o}
  out.nodes=o.nodes.map(r=>{
    const [id,...fields]=JSON.parse(r)
    assert(!ids.has(id))
    ids.set(id,hash(JSON.stringify(fields)))
    return JSON.stringify(fields)
  }).sort()
  assert.equal(new Set(ids.values()).size,ids.size)
  const key=id=>{assert(ids.has(id),'unknown endpoint '+id);return ids.get(id)}
  out.edges=o.edges.map(r=>{const [a,b,...f]=JSON.parse(r);return JSON.stringify([key(a),key(b),...f])}).sort()
  out.unresolved_refs=o.unresolved_refs.map(r=>{const [a,...f]=JSON.parse(r);return JSON.stringify([key(a),...f])}).sort()
  out.registry_files=o.registry_files.map(r=>JSON.parse(r)[0]).sort()
  return out
}
function summary(o){return Object.fromEntries(Object.entries(o).map(([k,v])=>[k,[v.length,hash(v.join('\n'))]]))}
module.exports={local,published,compare,summary,rows,normalize}

// Verify the reader against SQL and the writer's physical graph. Track the immutable
// inventory separately from estimated SDK mutation bytes (which include row keys).
const inventory=new Map(), catalogues=new Map()
async function segmented(graph,catalog,repo,sha,epoch,stats,reader){
  const [r]=await rows(catalog,'SELECT writer_epoch,head_sha,active_job_id,segment_root FROM repos WHERE repo_id=@repo',{repo})
  assert.deepEqual([r.writer_epoch,r.head_sha,r.active_job_id],[epoch,sha,null])
  assert.match(r.segment_root,/^[0-9a-f]{64}$/)
  const [job]=await rows(catalog,'SELECT job_id,state,target_sha,epoch FROM index_jobs WHERE repo_id=@repo ORDER BY epoch DESC LIMIT 1',{repo})
  assert.deepEqual([job.state,job.target_sha,job.epoch],['DONE',sha,epoch])
  const all=await rows(graph,'SELECT digest,payload FROM pool_graph_segments WHERE repo_id=@repo',{repo})
  const objects=new Map(all.map(({digest,payload})=>{assert.equal(hash(payload),digest);return [digest,payload]}))
  const previous=inventory.get(repo)||new Set()
  for(const digest of previous)assert(objects.has(digest),'old content vanished')
  const root=objects.get(r.segment_root)
  const manifest=JSON.parse(require('node:zlib').inflateRawSync(Buffer.from(root,'base64')))
  const version=process.env.SPANNERCG_COLUMNS==='1'?3:process.env.SPANNERCG_FRAGMENTS==='1'?2:1
  assert.deepEqual([manifest.v,manifest.repoId,manifest.sha,manifest.jobId,manifest.epoch],[version,repo,sha,job.job_id,epoch])
  const m=manifest.metadata
  assert.deepEqual([m.push_manifest_job,m.indexed_commit_sha,m['writer_epoch:'+repo],m.store_source],[job.job_id,sha,String(epoch),'1'])
  const active=new Set([r.segment_root])
  const last=catalogues.get(repo)||new Map()
  const surviving=manifest.files.filter(f=>last.has(f.path))
  const moved=surviving.filter(f=>f.contentHash!==last.get(f.path).contentHash)
  const data={}
  for(const kind of ['graph','sites','body']){
    const keys=f=>version>=2?f[kind].split(/[/:]/):[f[kind]]
    const ids=new Set(manifest.files.flatMap(keys))
    const added=[...ids].filter(id=>!previous.has(id))
    for(const digest of ids){
      assert(objects.has(digest),'missing '+kind)
      active.add(digest)
    }
    data[kind]={active:ids.size,added:added.length,bytes:added.reduce((n,id)=>n+objects.get(id).length,0)}
    if(process.env.FUNCTION_TRIAL==='1'){
      // Count distinct retained payloads in edited files, excluding untouched neighbors.
      const kept=[...new Set(moved.flatMap(keys))].filter(id=>previous.has(id))
      data[kind].kept=kept.length
      data[kind].keptBytes=kept.reduce((n,id)=>n+objects.get(id).length,0)
    }
  }
  const added=[...objects.keys()].filter(id=>!previous.has(id))
  const bytes=ids=>[...ids].reduce((n,id)=>n+Buffer.byteLength(objects.get(id)),0)
  if(stats.cold?.readKeys){
    const batches=stats.cold.readKeys, ids=batches.flat()
    assert(ids.includes(r.segment_root) && ids.every(id=>active.has(id)))
    Object.assign(stats.cold,{batches:batches.length,payloads:ids.length,bytes:bytes(ids)})
    delete stats.cold.readKeys
  }
  assert.equal(added.length,stats.tables['pool_graph_segments.insertOrUpdate'])
  assert(!previous.has(r.segment_root))
  for(const id of added)assert(active.has(id),'unexpected orphan segment')
  stats.segments={root:r.segment_root,manifestBytes:root.length,data,added:added.length,addedBytes:bytes(added),
    active:active.size,activeBytes:bytes(active),retained:objects.size,retainedBytes:bytes(objects.keys())}
  inventory.set(repo,new Set(objects.keys()))
  stats.sharing={owners:manifest.files.length,prior:surviving.length,contentChanges:moved.length,
    stableGraph:surviving.filter(f=>f.graph===last.get(f.path).graph).length,
    stableGraphWithContentChange:moved.filter(f=>f.graph===last.get(f.path).graph).length,
    stableSites:surviving.filter(f=>f.sites===last.get(f.path).sites).length,
    allReused:surviving.filter(f=>['graph','sites','body'].every(k=>f[k]===last.get(f.path)[k])).length}
  catalogues.set(repo,new Map(manifest.files.map(f=>[f.path,f])))
  const files=reader.db.prepare('SELECT path FROM files').all().map(r=>r.path)
  assert.deepEqual(files.toSorted(),manifest.files.map(f=>f.path).toSorted())
  const contents=await reader.getFileContents(files)
  const out=local({db:{getDb:()=>reader.db},snapshot:{file:path=>({content:contents.get(path)})}})
  out.registry_files=canon(await rows(catalog,'SELECT file_path,fingerprint FROM registry_files WHERE repo_id=@repo',{repo}),schema.registry_files[0])
  return out
}
module.exports.segmented=segmented
