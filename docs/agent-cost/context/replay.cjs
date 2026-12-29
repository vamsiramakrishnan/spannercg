const fs = require('node:fs'), path = require('node:path'), {execFileSync}=require('node:child_process');
const [dist, cases, results='raw.jsonl'] = process.argv.slice(2);
const {CodeGraph}=require(path.resolve(dist));
const {ToolHandler}=require(path.resolve(dist,'mcp/tools'));
const {SERVER_INSTRUCTIONS}=require(path.resolve(dist,'mcp/server-instructions'));
const samples = require('./sample.json');
(async()=>{
 fs.writeFileSync(results,'');
 for(const [repo,{revision,targets}] of Object.entries(samples)){
   const root=path.resolve(cases,repo+'-wide');
   if(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==revision) throw Error('Revision mismatch');
   const cg=await CodeGraph.openForQueries(root);
   try {
     const h=new ToolHandler(cg);
     for(const [label,tools] of [['default',''],['two','explore,node']]) {
       process.env.SPANNERCG_MCP_TOOLS=tools;
       const defs=await h.getTools();
       fs.appendFileSync(results,JSON.stringify({repo,schema:label,content:JSON.stringify({instructions:SERVER_INSTRUCTIONS,tools:defs})})+'\n');
     }
     for(const [idx,t] of targets.entries()){
       const options={focus:['spannercg_explore',{query:t.name,focus:true}],explore:['spannercg_explore',{query:t.name}],one:['spannercg_explore',{query:t.name,maxFiles:1}],node:['spannercg_node',{symbol:t.name,includeCode:true}]};
       const output={};
       const start=idx%Object.keys(options).length;
       const order=Object.keys(options);
       for(const kind of [...order.slice(start),...order.slice(0,start)]){
         process.env.SPANNERCG_MCP_TOOLS=kind==='node'?'explore,node':'';
         const [name,args]=options[kind];
         const a=await h.execute(name,args);
         if(a.isError)throw Error(JSON.stringify(a).slice(0,200));
         output[kind]=a.content.map(x=>x.text).join('\n');
       }
       const file=fs.readFileSync(path.join(root,t.path),'utf8').split(/\r?\n/);
       const expected=file.slice(t.start-1,t.end).map((text,i)=>String(i+t.start)+'\t'+text).join('\n');
       fs.appendFileSync(results,JSON.stringify({repo,...t,expected,output})+'\n');
     }
   }finally{cg.close()}
   console.log(repo,targets.length);
 }
})().catch(e=>{console.error(e);process.exitCode=1});
