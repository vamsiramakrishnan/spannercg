/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#110. */
require('node:assert/strict').equal(process.env.SPANNER_EMULATOR_HOST, '127.0.0.1:9010')
process.env.SPANNERCG_TELEMETRY='0'
const {Spanner}=require('@google-cloud/spanner')
const client=new Spanner({projectId:'local-fleet'})
if(!client.baseUrl?.includes('127.0.0.1')&&!client.options?.servicePath?.includes('127.0.0.1'))throw Error('need local transport')
const instance=client.instance('test')
const reg={backend:'cloud',gcpProjectId:'local-fleet',instance:'test',database:'catalog'}
module.exports={client,instance,reg}
