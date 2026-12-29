// The policy receives only a public task plus a tool interface, never the clean source or patch.
const { ts } = require('./projects.cjs')
function distance(a,b) {
  let costs=Array.from({length:b.length+1},(_,i)=>i)
  for(const c of a) {
    const row=[costs[0]+1]
    for(let j=0;j<b.length;j++) row.push(Math.min(1+row[j],1+costs[j+1],costs[j]+Number(b[j]!==c)))
    costs=row
  }
  return costs.at(-1)
}
function propose(task,text) {
  const numbered=new Map()
  let file
  for (const line of text.split('\n')) {
    const m=line.match(/^\*\*`([^`]+)`\*\* —|^\*\*Location:\*\* (.*?):\d+/)
    if (m) file=m[1]||m[2]
    const n=line.match(/^(\d+)\t(.*)$/)
    if(n&&file===task.file) numbered.set(Number(n[1]),n[2])
  }
  const origin = numbered.get(task.line)
  if(!origin || origin.slice(task.column-1,task.column-1+task.typo.length)!==task.typo) return
  let start=task.line,end=task.line
  while(numbered.has(start-1)) start--
  while(numbered.has(end+1)) end++
  const code=Array.from({length:end-start+1},(_,i)=>numbered.get(start+i)).join('\n')
  const candidates=new Set()
  // Try a standalone method body in a class only when a module parse failed.
  for(const prefix of ['', 'class Host {\n']) {
    const src=ts.createSourceFile('candidate.ts',prefix+code+(prefix?'\n}':''),ts.ScriptTarget.Latest,true)
    const pos=src.getPositionOfLineAndCharacter(task.line-start+Number(Boolean(prefix)),task.column-1)
    function visit(n){
      if (pos<n.pos || pos>=n.end) return
      if(ts.isFunctionDeclaration(n)||ts.isMethodDeclaration(n)||ts.isArrowFunction(n)||ts.isFunctionExpression(n)){
        const name=n.name?.text || ts.isVariableDeclaration(n.parent)&&n.parent.name?.text
        if(name===task.name)for(const p of n.parameters)if(ts.isIdentifier(p.name))candidates.add(p.name.text)
      }
      ts.forEachChild(n,visit)
    }
    visit(src)
    if(candidates.size)break
  }
  const ranked=[...candidates].map(name=>[name,distance(name,task.typo)]).sort((a,b)=>a[1]-b[1])
  if(!ranked.length||ranked[0][1]===ranked[1]?.[1]||ranked[0][1]>Math.ceil(task.typo.length/2))return
  return {file:task.file,line:task.line,column:task.column,old:task.typo,replacement:ranked[0][0]}
}
async function solve(task,arm,call) {
  const requests=[]
  if(arm==='at')requests.push(['spannercg_explore',{query:task.name,at:task.file+':'+task.line}])
  if(arm==='node-hinted')requests.push(['spannercg_node',{symbol:task.name,file:task.file,line:task.line,includeCode:true}])
  if(arm==='node')requests.push(['spannercg_node',{symbol:task.name,includeCode:true}])
  if(arm==='explore')requests.push(['spannercg_explore',{query:task.name}])
  if(arm==='focus')requests.push(['spannercg_explore',{query:task.name,focus:true}])
  requests.push(['Read',{file:task.file,offset:Math.max(1,task.line-25),limit:51}],['Read',{file:task.file}])
  for (const [name,args] of requests) {
    const proposal=propose(task,await call(name,args))
    if(proposal)return proposal
  }
}
module.exports={solve}
