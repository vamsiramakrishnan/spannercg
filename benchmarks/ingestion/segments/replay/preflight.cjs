// The preflight suite names a standing development database. Create its equivalent locally.
const {client,reg}=require('./db.cjs')
const {SpannerStore}=require('../scg/dist/db/spanner-store')
async function fixture(){
  const s=await SpannerStore.create({...reg,database:'cg-eval-excalidraw'})
  await s.setMetadata('schema_version','1')
  await s.close()
  await client.close()
}
fixture().catch(e=>{console.error(e);process.exit(1)})
