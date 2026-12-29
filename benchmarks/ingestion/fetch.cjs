// Only the pinned Git objects. Never execute code from the histories.
const {execFileSync}=require('node:child_process')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {input,plans}=require('./inputs.cjs'), windows=require('./revisions.json')
const sources=require('./sources.json').repositories
for (const [name,revs] of Object.entries(windows)){
  const {url,path:dir}=sources.find(r=>r.path===(name==='helpers'?'hono':name))
  const root=path.resolve(__dirname,'../corpus',dir)
  const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'inherit'})
  if(!process.argv.includes('--check')){
    fs.mkdirSync(root,{recursive:true})
    if(!fs.existsSync(root+'/.git'))git('init','-q')
    git('fetch','--no-tags','--depth='+revs.length,url,revs.at(-1))
  }
  assert.deepEqual(input(name).revs,revs)
  git('rev-list','--quiet','--objects','--missing=error',revs.at(-1))
  console.log(dir,name,revs.length,'verified')
}
assert.deepEqual(Object.keys(plans).sort(),Object.keys(windows).sort())
