const fs = require('node:fs'), path = require('node:path')
const [, , base, patch, work] = process.argv
const manifest=[['case0','9.1.1','src/index.ts','ResolveCache',207],['case3','3.23.5','src/parsers/enum.ts','parseEnumDef',11]]
const {spawnSync}=require('node:child_process')
process.env.SPANNERCG_NO_STORE_WORKER='1'
process.env.SPANNERCG_TELEMETRY='0'
process.env.SPANNERCG_RESOLVE_WORKERS='0'
process.env.SPANNERCG_PARSE_WORKERS='1'
const dir = (d,...rest)=>path.resolve(work,d,...rest);
const {CodeGraph}=require(path.resolve(base))
const out=[[],[],[]]
;(async()=>{
for(const [name,v,file,symbol,line] of manifest){
 const root=fs.mkdtempSync(path.resolve('source-'))
 try {
  fs.cpSync(dir(name,'consumer','src'),path.join(root,'src'),{recursive:true})
  const cg=CodeGraph.initSync(root)
  try{
   const stats=await cg.indexAll()
   if(stats.filesErrored)throw Error('index failed')
   for(const [arm,dist] of [base,patch,base].entries()){
    const {ToolHandler}=require(path.resolve(dist,'mcp/tools'))
    const command=['verify-change',v,'consumer',arm===1?'--group-diagnostics':'--json']
    const r=spawnSync(process.execPath,[path.resolve(arm===1?process.argv[5]:base,'bin/codegraph.js'),...command],{cwd:dir(name),encoding:'utf8'})
    if(r.status!==1 || !r.stdout.includes('regression')) throw Error(r.stderr+' '+r.stdout.slice(0,80))
    const method=arm===2?'spannercg_node':'spannercg_explore'
    process.env.SPANNERCG_MCP_TOOLS=arm===2?'explore,node':''
    const args=arm===2?{symbol,includeCode:true,file,line}:arm?{query:symbol,at:file+':'+line}:{query:symbol}
    const resp=await new ToolHandler(cg).execute(method,args)
    const text=resp.content[0].text
    const data=[name,'verify-change '+command.slice(1).join(' '),arm===2?JSON.stringify(JSON.parse(r.stdout)):r.stdout,method+' '+JSON.stringify(args),text]
    if(name==='case0'){
     const defs=fs.readFileSync(dir(name,v,'dist/cjs/index.d.ts'),'utf8')
     data.push('public declaration',defs.split('\n').find(x=>x.startsWith('export declare class LRUCache')))
     if(!text.includes("import LRUCache from")) data.push('read src/index.ts lines 1-10',fs.readFileSync(path.join(root,file),'utf8').split('\n').slice(0,10).join('\n'))
    }else if(!text.includes('enum: def.values'))data.push('read '+file,fs.readFileSync(path.join(root,file),'utf8'))
    out[arm].push(data.join('\n'))
    console.log(arm,name,text.length,data.length)
   }
  }finally{cg.close()}
 }finally{fs.rmSync(root,{recursive:true})}
}
for(const [arm,record] of out.entries())fs.writeFileSync(['A.txt','B.txt','C.txt'][arm],record.join('\n\n'))
})().catch(e=>{console.error(e);process.exitCode=1})
