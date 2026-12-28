/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#110. */
const {client,instance,reg}=require('./db.cjs')
const fs=require('node:fs')
async function init(){
 if(!(await instance.exists())[0]){
 const [,op]=await client.createInstance('test',{config:'emulator-config',nodes:1,displayName:'Local'});await op.promise()}
 const db=instance.database(reg.database)
 if(!(await db.exists())[0]){
 const schema=fs.readFileSync('../stack/src/registry/schema.registry.sql','utf8').replace(/^\s*--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean)
 const [,op]=await db.create({schema});await op.promise()}
 const count=Number(process.argv[2]||50000)
 for(let i=0;i<count;i+=1000){
 const rows=Array.from({length:1000},(_,j)=>({repo_id:'org/r'+String(i+j).padStart(5,'0'),graph_database:'shared:pool-a',head_sha:String(i+j).padStart(40,'0'),writer_epoch:1,updated_at:new Date(1760000000000+i+j)}))
 await db.table('repos').upsert(rows)
 if(i%10000===0)console.log(i)
 }
 console.log((await db.run({sql:'SELECT COUNT(*) n FROM repos',json:true}))[0])
 await db.close()
}
init().then(()=>client.close()).catch(e=>{console.error(e.message);process.exit(1)})
