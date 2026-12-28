// Preregister by compiler evidence and hash only. Selection never loads SpannerCG.
const { ts, options, checkout, hash, diagnostics } = require('./projects.cjs')
const fs = require('node:fs'), path = require('node:path')
const manifest = {}
for (const [repo,{revision,exclude}] of Object.entries(require('./exclude.json'))) {
  const root = checkout(repo,revision)
  try {
    const files = fs.readdirSync(root,{recursive:true})
      .filter(f=>/^(?:src|source|packages\/[^/]+\/src)\/.*(?<!\.d)\.ts$/.test(f))
      .filter(f=>!/(?:^|\/)(?:__tests__|tests?|benchmarks?|fixtures|examples)\/|\.(test|spec)\./.test(f))
      .map(f=>path.join(root,f)).sort()
    const p=ts.createProgram(files,options)
    const checker=p.getTypeChecker()
    const candidates=[]
    for(const file of files) {
      const src=p.getSourceFile(file)
      if (!src || diagnostics(p,src).length) continue
      const rel=path.relative(root,file)
      function visit(n){
        if((ts.isFunctionDeclaration(n)||ts.isMethodDeclaration(n)||ts.isArrowFunction(n))&&n.body){
          const name=n.name?.text || ts.isVariableDeclaration(n.parent)&&n.parent.name?.text
          if(name && /^#?[a-zA-Z$_][\w$]{2,}$/.test(name) && !exclude.includes(name)){
            const params=n.parameters.map(p=>p.name.text).filter(t=>t&&/^[A-Za-z_][a-zA-Z_0-9]{3,9}$/.test(t))
            function walk(x){
              if (ts.isIdentifier(x)&&params.includes(x.text)&&checker.getSymbolAtLocation(x)?.valueDeclaration?.parent===n) {
                const start=x.getStart(src)
                const {line,character}=src.getLineAndCharacterOfPosition(start)
                const rank=hash([revision,rel,name,line,character].join(':'))
                // Independent substitutions away from the initial character, not a deterministic inverse.
                const letters='abcdefghijklmnopqrstuvwxyz'
                let altered=x.text.split('')
                const edits=Math.ceil(x.text.length*0.4)
                for(let j=0;j<edits;j++){
                  const pos=1+(parseInt(rank.slice(0,4),16)+j)%(altered.length-1)
                  const replacement=letters[parseInt(rank.slice(4+j*2,6+j*2),16)%letters.length]
                  altered[pos]=replacement===altered[pos] ? (replacement==='x'?'y':'x') : replacement
                }
                const typo=altered.join('')
                if(!src.text.includes(typo))candidates.push({rank,file:rel,name,line:line+1,column:character+1,typo,originalHash:hash(src.text),start})
              }
              ts.forEachChild(x,walk)
            }
            walk(n.body)
          }
        }
        ts.forEachChild(n,visit)
      }
      visit(src)
    }
    const tasks=[]
    for(const c of candidates.sort((a,b)=>a.rank.localeCompare(b.rank))) {
      if(tasks.some(x=>x.file===c.file||x.name===c.name))continue
      const {rank,start,...task}=c
      tasks.push(task)
      if(tasks.length>=10)break
    }
    manifest[repo]={revision,eligibleFiles:new Set(candidates.map(r=>r.file)).size,tasks}
    console.log(repo, manifest[repo].eligibleFiles, tasks.length,tasks.map(t=>t.name))
  }finally{ fs.rmSync(root,{force:true,recursive:true}) }
}
fs.writeFileSync('tasks.json',JSON.stringify(manifest,null,2)+'\n')
