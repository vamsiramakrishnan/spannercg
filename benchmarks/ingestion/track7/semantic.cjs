// Diagnostic only. Run a private, disposable writer with no remote backend.
// The parked TS rows are provisional. Only the completed graph can be published.
const fs=require('node:fs'), assert=require('node:assert/strict')
const {TRACK7_REPLAY:r,TRACK7_SRC,RESULTS}=process.env
for(const k of Object.keys(process.env)) if(/^SPANNERCG_(SPANNER|REGISTRY)_/.test(k)) delete process.env[k]
process.env.SPANNERCG_DEMAND='1'
const {input,prepare}=require(r+'/inputs.cjs'), {local,summary}=require(r+'/check.cjs')
const {digest}=require('./oracle.cjs'), c=require('./oracle.json').fa38120
const {CodeGraph}=require(TRACK7_SRC+'/dist')
const {TypeScriptCalls}=require(TRACK7_SRC+'/dist/resolution/typescript')
const bind=TypeScriptCalls.prototype.resolve, plan=input(c.name), now=()=>performance.now()
const options=revision=>({git:{revision,paths:plan.patterns},typeScript:{
  config:'packages/typescript/test/tsconfig.json',conditions:['@typescript/source'],declarations:require(r+'/declarations.cjs')()}})

async function trial(lazy,rep) {
  const root=fs.mkdtempSync('/tmp/scg-pull-')
  let cg
  try {
    prepare(plan,root)
    cg=CodeGraph.initSync(root)
    assert((await cg.indexAll(options(c.from))).success)
    assert.deepEqual(summary(local(cg,root)),c.before.summary)
    let collecting=lazy, compiler, calls=0, targets
    const pending=new Map()
    TypeScriptCalls.prototype.resolve=function(ref) {
      if(!collecting){calls++;return bind.call(this,ref)}
      assert(ref.rowId!=null)
      if(compiler) assert.equal(compiler,this)
      compiler=this
      pending.set(ref.rowId,ref)
      return null
    }
    const answers=[], at={}, counts={}
    function force(){
      if(!pending.size)return
      collecting=false
      cg.resolver.resolveAndPersist([...pending.values()])
      pending.clear()
    }
    const t=now()
    await cg.sync(options(c.to))
    const staged=now()-t, parked=pending.size
    let forcedAt
    for(const id of c.probes){
      if(pending.size){
        // Every successful TS binding selects a non-import/non-file node
        // from the declaration's exact file in this compiler program.
        targets??=new Set(compiler.program.getSourceFiles().map(f=>compiler.relative(f.fileName)))
        const n=cg.queries.getNodeById(id)
        if(n && n.kind!=='file' && n.kind!=='import' && targets.has(n.filePath)){
          forcedAt=answers.length+1
          force()
        }
      }
      answers.push(cg.queries.getIncomingEdges(id))
      if([1,2,5,10,100].includes(answers.length)){
        at[answers.length]=now()-t
        counts[answers.length]=calls
      }
    }
    force()
    const complete=now()-t
    answers.forEach((v,j)=>assert.deepEqual(digest(v),c.after.answers[c.probes[j]]))
    assert.deepEqual(summary(local(cg,root)),c.after.summary)
    return {rep,lazy,staged,parked,forcedAt,at,counts,complete,calls}
  } finally {
    TypeScriptCalls.prototype.resolve=bind
    if(cg) cg.close()
    fs.rmSync(root,{recursive:true,force:true})
  }
}
async function main(){
  const results=[]
  for(let rep=0;rep<3;rep++)for(const lazy of [rep%2===1,rep%2===0]){
    const x=await trial(lazy,rep)
    results.push(x)
    console.log(JSON.stringify(x))
  }
  fs.writeFileSync(RESULTS+'/semantic.json',JSON.stringify(results,null,2)+'\n',{flag:'wx'})
}
main().catch(e=>{console.error(e);process.exit(1)})
