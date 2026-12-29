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
