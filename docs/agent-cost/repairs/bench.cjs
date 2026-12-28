const {ts,options,checkout,hash,diagnostics} = require('./projects.cjs')
const {solve}=require('./solver.cjs')
const {performance}=require('node:perf_hooks')
const path=require('node:path'), fs=require('node:fs'), assert=require('node:assert/strict')
process.env.SPANNERCG_NO_STORE_WORKER='1'
process.env.SPANNERCG_TELEMETRY='0'
process.env.SPANNERCG_RESOLVE_WORKERS='0'
process.env.SPANNERCG_PARSE_WORKERS='1'
function load(dist) {
  const dir=path.resolve(dist)
  return {
    CodeGraph:require(dir).CodeGraph,
    Handler:require(path.join(dir,'mcp/tools')).ToolHandler,
    instructions:require(path.join(dir,'mcp/server-instructions')).SERVER_INSTRUCTIONS
  }
}
const baseline=load(process.argv[2]), patched=load(process.argv[4])
const records=process.argv[5]||'raw.jsonl'
fs.writeFileSync(records,'')
const log=record=>fs.appendFileSync(records, JSON.stringify(record)+'\n')
function edit(text,at,value,expected) {
  const lines=text.split('\n'), line=lines[at.line-1], i=at.column-1
  if(expected)assert.equal(line.slice(i,i+expected.length),expected)
  lines[at.line-1]=line.slice(0,i)+value+line.slice(i+(expected||value).length)
  return lines.join('\n')
}
function compile(root,tasks) {
  const p=ts.createProgram(tasks.map(t=>path.join(root,t.file)),options)
  return tasks.map(task=>{
    const source=p.getSourceFile(path.join(root,task.file))
    const errors=diagnostics(p,source)
    return errors.map(e=>({
      code:e.code,line:e.start==null?0:source.getLineAndCharacterOfPosition(e.start).line+1,
      column:e.start==null?0:source.getLineAndCharacterOfPosition(e.start).character+1,
      message:ts.flattenDiagnosticMessageText(e.messageText,'\n').replaceAll(root,'<root>')
    }))
  })
}
async function run(repo,{revision,tasks}) {
  const root=checkout(repo,revision)
  try{
    const clean=compile(root,tasks)
    const seeded=tasks.map((t,i)=>{
      const absolute=path.join(root,t.file)
      const source=fs.readFileSync(absolute,'utf8')
      assert.equal(hash(source),t.originalHash)
      assert.deepEqual(clean[i],[],t.file)
      const broken=edit(source,t,t.typo)
      fs.writeFileSync(absolute,broken)
      return broken
    })
    const problems=compile(root,tasks)
    problems.forEach((errors,i)=>assert(errors.some(e=>[2304,2552].includes(e.code)&&e.line===tasks[i].line&&e.column===tasks[i].column),
      JSON.stringify([tasks[i].name,errors]).slice(0,650)))
    const indexStart=performance.now()
    const writer=baseline.CodeGraph.initSync(root)
    try{
      const result=await writer.indexAll()
      assert(result.success && !result.filesErrored, JSON.stringify(result.errors?.slice(0,2)))
      log({repo,kind:'index',files:result.filesIndexed,ms:performance.now()-indexStart})
    }finally{writer.close()}
    const arms=['explore','node','node-hinted','focus','at','read']
    for(const arm of arms) {
      const engine=['at','focus'].includes(arm)?patched:baseline
      process.env.SPANNERCG_MCP_TOOLS=arm.startsWith('node')?'explore,node':''
      const results=[]
      const graph=arm==='read'?undefined:await engine.CodeGraph.openForQueries(root)
      try {
        const h=graph?new engine.Handler(graph):undefined
        const tools=h?await h.getTools():[]
        if(engine===patched) {
          const fields=tools.find(t=>t.name==='spannercg_explore').inputSchema.properties
          assert(fields[arm], 'Patched MCP does not advertise '+arm)
        }
        log({repo,kind:'schema',arm,content:h?JSON.stringify({instructions:engine.instructions,tools}):''})
        for(const [i,t] of tasks.entries()) {
          const issue={request:'Repair the misspelled parameter reference in this function.',file:t.file,name:t.name,
            line:t.line,column:t.column,typo:t.typo,diagnostic:problems[i].find(e=>e.line===t.line&&e.column===t.column)}
          const calls=[]
          const start=performance.now()
          const patch=await solve(issue,arm,async(name,args)=>{
            let text
            if (name==='Read') {
              const lines=fs.readFileSync(path.join(root,args.file),'utf8').split('\n')
              const first=(args.offset||1)-1, end=args.limit?first+args.limit:lines.length
              text='**Location:** '+args.file+':'+(first+1)+'\n'+lines.slice(first,end).map((line,k)=>(first+k+1)+'\t'+line).join('\n')
            } else {
              const res=await h.execute(name,args)
              text=res.content.map(c=>c.text).join('\n')
            }
            calls.push({name,args,text})
            return text
          })
          results.push({repo,kind:'repair',arm,issue,calls,patch,lookupAndSolveMs:performance.now()-start})
        }
      }finally{graph?.close()}
      // Every arm sees identical corrupt source. No edits are visible to other tasks until all
      // retrievals have completed. Compiler checks use a fresh program for each arm.
      const start=performance.now()
      for(const [i,t] of tasks.entries()) {
        const patch=results[i].patch
        const file=path.join(root,t.file)
        if(patch) {
          assert.equal(patch.file,t.file)
          fs.writeFileSync(file,edit(seeded[i],patch,patch.replacement,patch.old))
        }
      }
      const final=compile(root,tasks)
      const checkMs=performance.now()-start
      for(const [i,t] of tasks.entries()) {
        const file=path.join(root,t.file)
        const actual=hash(fs.readFileSync(file))
        const pass=actual===t.originalHash&&final[i].length===0
        log({...results[i],before:problems[i],after:final[i],pass,restoredHash:actual})
        fs.writeFileSync(file,seeded[i])
      }
      log({repo,kind:'verification',arm,ms:checkMs})
      console.log(repo,arm,'attempts',results.length,'compiler clean',final.filter(err=>!err.length).length,'fallbacks',results.filter(r=>r.calls.length>1).length)
    }
  }finally{fs.rmSync(root,{force:true,recursive:true})}
}
;(async()=>{for(const [repo,suite] of Object.entries(require('./tasks.json')))await run(repo,suite)})().catch(e=>{console.error(e);process.exitCode=1})
