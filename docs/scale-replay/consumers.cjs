/** Local Spanner Emulator measurement for cloudspannerecosystem/spannercg#110. */
const { reg, client, instance } = require('./db.cjs')
const { RegistryStore } = require('../consumers/dist/registry/registry-store')
const { parseScipSymbol, symbolHash } = require('../consumers/dist/registry/symbol-parser')
const assert = require('node:assert/strict'), fs = require('node:fs')
const symbol = 'scip-typescript npm pkg 1.0.0 Api#call().'
const norm = parseScipSymbol(symbol).symbolNorm
const id = i => 'org/r' + String(i).padStart(5, '0')
const versions = ['1.0.0', '2.0.0', null], matches = ['exact', 'different', 'unknown']
const row = i => ({
  repo_id: id(i), file_path: 'src/a.ts', edge_kind: 'calls',
  symbol_hash: symbolHash(norm), symbol_norm: norm, node_id: 'id' + i,
  version_ref: versions[i % 3], occ_count: i + 1, first_line: i % 2 ? null : i + 1
})
async function main() {
  const db = instance.database(reg.database)
  for (let i=0; i<50000; i+=1000) {
    await db.table('symbol_refs').insert(Array.from({length: 1000}, (_, j) => row(i+j)))
  }
  await db.table('symbol_refs').insert([
    {...row(0), edge_kind:'uses'}, {...row(0), file_path:'src/b.ts'},
    {...row(0), file_path:'src/should-not-match.ts', symbol_norm: norm + 'wrong'}
  ])
  await db.close()
  const store = RegistryStore.open(reg)
  const check = async (s, allowedRepoIds, limit) => {
    const results = []
    let after
    do {
      const { consumers, next } = await store.lookupConsumers(s, {allowedRepoIds, limit, after})
      assert(consumers.length <= limit)
      results.push(...consumers)
      after = next
      assert(results.length < 100)
    } while (after)
    return results
  }
  assert.deepEqual(await check(symbol, [], 1), [])
  const first = await check(symbol, [id(0),id(2)], 1)
  assert.deepEqual(first.map(r=>[r.repoId,r.filePath,r.edgeKind,r.versionMatch]), [
    [id(0),'src/a.ts','calls','exact'], [id(0),'src/a.ts','uses','exact'],
    [id(0),'src/b.ts','calls','exact'], [id(2),'src/a.ts','calls','unknown']
  ])
  assert.deepEqual((await check(norm, [id(0)], 2)).map(r=>r.versionMatch), Array(3).fill('unknown'))
  console.log('Verified edge, file and repo keyset boundaries, denied repos, normalized equality and unknown version')
  const times = []
  let seen = 0
  fs.writeFileSync('consumers.jsonl','')
  // Fifty scopes of 800 allowed IDs out of 1000, excluding every fifth repo.
  for (let offset=0;offset<50000;offset+=1000) {
    const scope = Array.from({length: 1000}, (_,i)=>i+offset).filter(i=>i%5)
    const allowedRepoIds = scope.map(id)
    let after, index=0
    do {
      const start = performance.now()
      const { consumers, next } = await store.lookupConsumers(symbol, {allowedRepoIds,limit:100,after})
      const ms = performance.now() - start
      assert.equal(consumers.length,100)
      for (const actual of consumers) {
        const i = scope[index++]
        assert.deepEqual(actual, {repoId:id(i),filePath:'src/a.ts',edgeKind:'calls',nodeId:'id'+i,
          occCount:i+1,firstLine:i%2?null:i+1,versionRef:versions[i%3],versionMatch:matches[i%3]})
      }
      times.push(ms)
      fs.appendFileSync('consumers.jsonl',JSON.stringify({offset,index,ms,ok:true})+'\n')
      after = next
    } while (after)
    assert.equal(index,scope.length)
    seen+=index
    if(offset%10000===0) console.log('checked', seen)
  }
  await store.close()
  times.sort((a,b)=>a-b)
  console.log({seen,pages:times.length,ms_p50_p95_p99_max:[.5,.95,.99,1].map(p=>times[Math.ceil(times.length*p)-1])})
}
main().then(()=>client.close()).catch(e=>{console.error(e);process.exit(1)})
