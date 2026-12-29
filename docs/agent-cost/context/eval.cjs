const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const [orig,dist,cases]=process.argv.slice(2)
process.env.SPANNERCG_NO_STORE_WORKER='1'
process.env.SPANNERCG_TELEMETRY='0'
process.env.SPANNERCG_MCP_TOOLS=''
const samples=require('./sample.json')
const calls=[]
const ids=text=>[...text.matchAll(/^\[source ([\w-]{22})\]$/gm)].map(m=>m[1])
async function run(handler,args){
 const r=await handler.execute('spannercg_explore',args)
 assert.ok(!r.isError,JSON.stringify(r).slice(0,120))
 return r.content[0].text
}
;(async()=>{
for(const [repo,qs] of Object.entries(require('./queries.json'))){
 const root=path.resolve(cases,repo+'-wide')
 assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),samples[repo].revision)
 const cg=await require(path.resolve(orig)).CodeGraph.openForQueries(root)
 try {
  const [baseline,final]=[orig,dist].map(d=>new (require(path.resolve(d,'mcp/tools')).ToolHandler)(cg))
  const seen=new Map()
  for(const query of qs) {
    const args={query}, list={query,evidence:'list'}, hold={...list,retained:[...seen.keys()].slice(-64)}
    const standard=await run(baseline,args)
    assert.equal(await run(final,args),standard)
    const labeled=await run(final,list)
    const response=await run(final,hold)
    let restored=response, reused=0
    for(const [,id] of response.matchAll(/^\[retained ([\w-]{22})\]$/gm)){
      const earlier=seen.get(id)
      assert.ok(earlier)
      const expanded=await run(final,{query,evidence:id})
      const block=expanded.slice(expanded.indexOf('\n')+1)
      assert.ok(earlier.includes(block+'\n[source '+id+']'))
      restored=restored.replace('[retained '+id+']',()=>block+'\n[source '+id+']')
      reused++
    }
    assert.ok(restored===labeled); assert.ok(labeled.length<=25000)
    for(const id of ids(response))seen.set(id,response)
    calls.push({repo,query,standard,labeled,response,args,list,hold,reused})
    console.log(repo,calls.length,ids(response).length,reused)
  }
 }finally{cg.close()}
}
fs.writeFileSync('turns.json',JSON.stringify(calls))
})().catch(e=>{console.error(e.message.slice(0,300),e.stack.split('\n').slice(-2));process.exitCode=1})
