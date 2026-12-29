// Compare the Git-backed resolver with a separate TypeScript program over a physical checkout.
// No arguments runs a local diagnostic. Pass the measured JSONL file(s) to verify published data.
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path')
const ts=require('typescript'),{input,prepare,checkout}=require('./inputs.cjs'),{local,summary}=require('./check.cjs')
const base=require('../frozen/dist/index').CodeGraph,candidate=require('../scg/dist/index').CodeGraph
const plan=input('typescript'),sha=plan.revs.at(-1),tmp=fs.mkdtempSync('/tmp/scg-ts-')
const prefix='packages/typescript/',config=prefix+'test/tsconfig.json',conditions=['@typescript/source']
const full=tmp+'/oracle', samples=process.argv.slice(2)
console.log=console.error

function oracle(){
  prepare({...plan,patterns:[prefix,...plan.patterns]},full);checkout(full,sha)
  const settings=ts.getParsedCommandLineOfConfigFile(path.join(full,config),{customConditions:conditions,
    typeRoots:[path.resolve(__dirname,'node_modules/@types')]},{...ts.sys,onUnRecoverableConfigFileDiagnostic:d=>{throw Error(d.messageText)}})
  assert.deepEqual(settings.errors,[])
  const files=['async','sync'].map(kind=>path.join(full,prefix,'test',kind,'api.test.ts'))
  const program=ts.createProgram(files,settings.options), checker=program.getTypeChecker(), sites=[]
  for(const file of files){
    const source=program.getSourceFile(file)
    function visit(node){
      if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.getText(source)==='api.close'){
        const {line,character}=source.getLineAndCharacterOfPosition(node.getStart(source))
        const declarations=checker.getSymbolAtLocation(node.expression.name)?.getDeclarations()
        assert.equal(declarations?.length,1)
        const def=declarations[0],file=def.getSourceFile()
        const token=file.getLineAndCharacterOfPosition(def.name.getStart(file))
        sites.push({caller:path.relative(full,source.fileName),line:line+1,col:character,
          receiver:checker.typeToString(checker.getTypeAtLocation(node.expression.expression)),
          file:path.relative(full,file.fileName),start:file.getLineAndCharacterOfPosition(def.getStart(file)).line+1,
          name:def.name.getText(file),tokenLine:token.line+1,tokenCol:token.character})
      }
      ts.forEachChild(node,visit)
    }
    visit(source)
  }
  assert.equal(sites.length,10)
  assert.equal(new Set(sites.map(s=>[s.caller,s.line,s.col].join(':'))).size,10)
  return sites
}

async function evaluate(arm,paths,sites){
  const root=tmp+'/'+arm+paths.length, git=arm==='candidate'
  prepare({...plan,patterns:paths},root)
  process.env.SPANNERCG_STABLE_IDS='1'
  process.env.SPANNERCG_POSITION_MAPS=git?'1':'0'
  const cg=(git?candidate:base).initSync(root)
  try{
    const result=await cg.indexAll({git:{revision:sha,paths},typeScript:{config,conditions,declarations:require('./declarations.cjs')()}})
    assert(result.success&&!result.filesErrored,JSON.stringify(result.errors?.slice(0,2)))
    if(git)for(const f of [...paths,config,...sites.map(s=>s.file)])assert(!fs.existsSync(path.join(root,f)),f+' was materialized')
    const digest=summary(local(cg,full)), db=cg.db.getDb()
    assert.equal(digest.files[0],paths.length)
    const calls=db.prepare(`SELECT t.file_path file,t.name,t.start_line start,t.start_column startCol,
      t.end_line end,t.end_column endCol,json_extract(e.metadata,'$.resolvedBy') resolver
      FROM edges e JOIN nodes src ON src.id=e.source JOIN nodes t ON t.id=e.target
      WHERE e.kind='calls' AND src.file_path=? AND e.line=? AND e.col=?
      AND (json_extract(e.metadata,'$.refName')='api.close' OR t.name='close')`)
    const refs=db.prepare(`SELECT status FROM unresolved_refs WHERE file_path=? AND line=? AND col=?
      AND reference_kind='calls' AND reference_name='api.close'`)
    const decisions=sites.map(s=>{
      const params=[s.caller,s.line,s.col], targets=calls.all(...params),pending=refs.all(...params)
      const t=targets[0]
      const exact=targets.length===1&&pending.length===0&&t.file===s.file&&t.name===s.name&&t.start===s.start&&
        (t.start<s.tokenLine||t.startCol<=s.tokenCol)&&(t.end>s.tokenLine||t.end===s.tokenLine&&t.endCol>s.tokenCol)
      const outcome=exact?'exact':targets.length?'falsePositive':pending.length===1?'unresolved':'missingOrDuplicate'
      return {outcome,targets,pending}
    })
    const counts=Object.fromEntries(['exact','falsePositive','unresolved','missingOrDuplicate'].map(k=>[k,decisions.filter(r=>r.outcome===k).length]))
    return {arm,files:paths.length,counts,digest,decisions}
  }finally{cg.close()}
}

async function run(){
  assert.equal(sha,'89f33179f4362995cc4a9d523e49493f52127b31')
  const sites=oracle(),extra=[...new Set(sites.map(s=>s.file))], results=[],verified=[]
  assert.equal(extra.length,2)
  for(const paths of [plan.patterns,plan.patterns.concat(extra)]){
    for(const arm of ['base','candidate'])results.push(await evaluate(arm,paths,sites))
  }
  for(const filename of samples){
    const pair=fs.readFileSync(filename,'utf8').trim().split('\n').map(JSON.parse).filter(r=>r.sha===sha)
    assert.deepEqual(pair.map(r=>r.arm).sort(),['base','candidate'])
    assert.equal(pair[0].remote.files[0],pair[1].remote.files[0])
    for(const r of pair){
      const result=results.find(x=>x.arm===r.arm&&x.files===r.remote.files[0])
      assert(result,'Unexpected source set')
      assert.deepEqual(r.remote,result.digest,r.arm+' published rows differ from local rebuild at '+sha)
      verified.push({sample:path.basename(filename),arm:r.arm,files:result.files})
    }
  }
  process.stdout.write(JSON.stringify({sha,typescript:ts.version,config,conditions,extra,verified,sites,results},null,2)+'\n')
  for(const r of results.filter(x=>x.arm==='candidate')){
    const expected=r.files===plan.patterns.length?'unresolved':'exact'
    assert.equal(r.counts[expected],sites.length,JSON.stringify(r.counts))
    if(expected==='exact')assert(r.decisions.every(d=>d.targets[0].resolver==='typescript'))
  }
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}))
