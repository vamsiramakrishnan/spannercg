// Independent, broader checker audit of named TS calls in the two published tip slices.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),ts=require('typescript')
const {input,prepare,checkout}=require('./inputs.cjs'),{local,summary}=require('./check.cjs')
const base=require('../frozen/dist/index').CodeGraph,candidate=require('../scg/dist/index').CodeGraph
const plan=input('typescript'),sha=plan.revs.at(-1),tmp=fs.mkdtempSync('/tmp/audit-')
const prefix='packages/typescript/',config=prefix+'test/tsconfig.json',conditions=['@typescript/source'],full=tmp+'/oracle'
const extra=['async','sync'].map(kind=>prefix+'src/api/'+kind+'/api.ts')
const rel=f=>path.relative(full,f), key=(p,l,c)=>[p,l,c].join('|')
console.log=console.error
function oracle(paths){
  const settings=ts.getParsedCommandLineOfConfigFile(path.join(full,config),{customConditions:conditions,
    typeRoots:[path.resolve(__dirname,'node_modules/@types')]},{...ts.sys,onUnRecoverableConfigFileDiagnostic:d=>{throw Error(d.messageText)}})
  assert.deepEqual(settings.errors,[])
  const files=paths.filter(p=>p.endsWith('.ts')).map(p=>path.join(full,p))
  const program=ts.createProgram(files,settings.options), checker=program.getTypeChecker(), calls=new Map()
  let total=0
  for(const file of files){
    const sf=program.getSourceFile(file)
    function visit(node){
      ts.forEachChild(node,visit)
      if(!ts.isCallExpression(node))return
      total++
      const callee=ts.isPropertyAccessExpression(node.expression)?node.expression.name:node.expression
      if(!ts.isIdentifier(callee))return
      const start=sf.getLineAndCharacterOfPosition(node.getStart(sf))
      const k=key(rel(file),start.line+1,start.character)
      if(calls.has(k)){calls.set(k,null);return}
      calls.set(k,null)
      let symbol=checker.getSymbolAtLocation(callee)
      if(symbol?.flags & ts.SymbolFlags.Alias)symbol=checker.getAliasedSymbol(symbol)
      const defs=symbol?.getDeclarations()
      if(defs?.length!==1||!defs[0].name||!ts.isIdentifier(defs[0].name))return
      const d=defs[0], src=d.getSourceFile(), target=rel(src.fileName)
      if(!target.startsWith(prefix))return
      const pos=src.getLineAndCharacterOfPosition(d.name.getStart(src))
      const end=src.getLineAndCharacterOfPosition(d.getEnd())
      calls.set(k,{file:target,name:d.name.text,line:pos.line+1,column:pos.character,end:end.line+1,inGraph:paths.includes(target)})
    }
    visit(sf)
  }
  return {total,calls:[...calls].filter(([,d])=>d)}
}
async function measure(arm,paths,file,sites){
  const root=tmp+'/'+arm+paths.length,git=arm==='candidate'
  prepare({...plan,patterns:paths},root)
  process.env.SPANNERCG_STABLE_IDS='1'
  const graph=(git?candidate:base).initSync(root)
  try{
    const r=await graph.indexAll({git:{revision:sha,paths},typeScript:{config,conditions,declarations:require('./declarations.cjs')()}})
    assert(r.success&&!r.filesErrored)
    const reference=fs.readFileSync('../objlogs/'+file+'.jsonl','utf8').trim().split('\n').map(JSON.parse).find(x=>x.sha===sha&&x.arm===arm)
    assert.deepEqual(summary(local(graph,full)),reference.remote)
    const rows=graph.db.getDb().prepare(`SELECT s.file_path caller,e.line l,e.col c,t.file_path file,t.name,t.start_line start,
      t.start_column col,t.end_line end,t.end_column endCol FROM edges e JOIN nodes s ON s.id=e.source JOIN nodes t ON t.id=e.target
      WHERE e.kind='calls' AND s.file_path LIKE '%.ts'`).all()
    const targets=new Map()
    for(const {caller,l,c,...t} of rows){
      const k=key(caller,l,c)
      if(!targets.has(k))targets.set(k,[])
      targets.get(k).push(t)
    }
    return sites.map(([site,d])=>{
      const hits=targets.get(site)??[]
      const t=hits[0]
      const exact=hits.length===1 && t.file===d.file && t.name===d.name &&
        (t.start<d.line||t.start===d.line&&t.col<=d.column) && (t.end>d.line||t.end===d.line&&t.endCol>d.column)
      return {status:exact?'matched':hits.length?'disagreed':'noEdge',hits}
    })
  }finally{graph.close()}
}
async function main(){
  process.env.SPANNERCG_POSITION_MAPS="1"
  prepare({...plan,patterns:[prefix,...plan.patterns]},full);checkout(full,sha)
  const slices=[]
  for(const [files,log] of [[plan.patterns,'final'],[plan.patterns.concat(extra),'extended']]){
    const {total,calls}=oracle(files)
    const prior=await measure('base',files,log,calls), next=await measure('candidate',files,log,calls)
    const rows=calls.map(([site,expected],i)=>({site,expected,previous:prior[i],final:next[i]}))
    const counts={}
    for(const {expected,previous,final} of rows){
      const k=[expected.inGraph?'selected':'outside',previous.status,final.status].join('/')
      counts[k]=(counts[k]??0)+1
    }
    slices.push({files:files.length,total,comparable:rows.length,counts,rows})
  }
  process.stdout.write(JSON.stringify({sha,typescript:ts.version,slices},null,2)+'\n')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}))
