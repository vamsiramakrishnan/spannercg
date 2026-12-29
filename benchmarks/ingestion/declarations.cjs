// Supply the dependency requested by the project ("types": ["node"]) from the locked install.
// The engine receives declaration bytes, never a path into an ambient working tree.
const fs=require('node:fs'),path=require('node:path')
module.exports=()=>{
  const prefix='node_modules/@types/node/',dir=path.join(__dirname,prefix)
  const files=fs.readdirSync(dir,{recursive:true}).filter(p=>p==='package.json'||p.endsWith('.d.ts')).sort()
  return new Map(files.map(name=>[prefix+name,fs.readFileSync(path.join(dir,name),'utf8')]))
}
