// bash with-emulator.sh bash -ec 'node seed.cjs; bash hono-push.sh 120'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const host = process.env.SPANNER_EMULATOR_HOST
assert.match(host, /^127\.0\.0\.1:9063$/)
const { client, instance, reg } = require('./db.cjs')
assert.equal(process.env.SPANNER_EMULATOR_HOST, host)
Object.assign(process.env, { SPANNERCG_NO_STORE_WORKER:'1', SPANNERCG_RESOLVE_WORKERS:'0',
  SPANNERCG_SPLIT_EVERY:'0', SPANNERCG_TELEMETRY:'0' })
const [, , scratch, sha, samples] = process.argv
const n = Number(samples), warm = 3, file = 'src/utils/body.ts', output = process.env.PUSH_OUTPUT || 'hono-push.jsonl'
assert(Number.isInteger(n) && n > 0)
const catalog = instance.database(reg.database)
const hash = value => createHash('sha256').update(value).digest('hex')
const base = path.resolve(process.env.REPO_BASE || '../design-base', 'dist')
const candidate = path.resolve(process.env.REPO_CANDIDATE || '../push-pr', 'dist')
const rows = async (db, sql, params) => (await db.run({ sql, params, json:true }))[0]

async function snapshot() {
  const [{ total }] = await rows(catalog, 'SELECT COUNT(*) AS total FROM repos')
  assert.equal(total, 50000)
  const { CodeGraph } = require(base + '/index')
  const local = CodeGraph.initSync(scratch + '/base')
  await local.indexAll()
  const { fileCount, nodeCount, edgeCount } = await local.getStats()
  assert.deepEqual([fileCount, nodeCount, edgeCount], [268, 3922, 20120])
  local.close()
  fs.cpSync(scratch + '/base', scratch + '/candidate', {recursive:true})
  console.log({ host, sha, total, fileCount, nodeCount, edgeCount, file, n, warm })
}

async function variant(name, dist, repo) {
  const database = 'hono-' + name, root = scratch + '/' + name
  const { CodeGraph } = require(dist + '/index')
  const { SpannerStore } = require(dist + '/db/spanner-store')
  const { RegistryStore } = require(dist + '/registry/registry-store')
  const { computeFingerprint, gitHead } = require(dist + '/db/spanner-push')
  assert.equal(gitHead(root), sha)
  const writer = await CodeGraph.open(root), db = writer.db.getDb()
  const source = fs.readFileSync(path.join(root, file), 'utf8')
  const symbol = db.prepare("SELECT id, docstring FROM nodes WHERE file_path=? AND name='parseFormData'").get(file)
  const phrase = 'Parses form data from a request.'
  assert(source.includes(phrase) && symbol.docstring.includes(phrase))
  await catalog.table('repos').update({ repo_id:repo, graph_database:database, head_sha:sha })
  const store = await SpannerStore.create({...reg, database})
  const graph = instance.database(database)
  let sample
  for (const [cls, method, key] of [[SpannerStore,'getAllFiles','graph'],
    [RegistryStore,'getRegistryFiles','registry']]) {
    const read = cls.prototype[method]
    cls.prototype[method] = async function(...args) {
      const start = performance.now()
      const result = await read.apply(this, args)
      if (sample) {
        sample[key+'Ms'] = (sample[key+'Ms'] || 0) + performance.now() - start
        sample[key+'Rows'] = (sample[key+'Rows'] || 0) + (result.size ?? result.length)
        sample[key+'Reads'] = (sample[key+'Reads'] || 0) + 1
      }
      return result
    }
  }
  async function push() {
    sample = {}
    Object.assign(process.env, { SPANNERCG_SPANNER_BACKEND:'cloud', SPANNERCG_SPANNER_PROJECT:reg.gcpProjectId,
      SPANNERCG_SPANNER_INSTANCE:reg.instance, SPANNERCG_SPANNER_DATABASE:database,
      SPANNERCG_REGISTRY_DATABASE:reg.database, SPANNERCG_REGISTRY_REPO_ID:repo })
    const start = performance.now()
    const result = await writer.pushToSpanner({storeSource:true})
    const metrics = {ms:performance.now()-start, ...sample}
    sample = null
    return {result, metrics}
  }
  const first = await push()
  assert.deepEqual([first.result.filesPushed, first.result.registry.filesPushed], [268, 268])
  console.log(name, 'initial full push ms', first.metrics.ms)
  const editDoc = db.prepare('UPDATE nodes SET docstring=? WHERE id=?')
  const editFile = db.prepare('UPDATE files SET content_hash=?, size=? WHERE path=?')
  return {
    async edit(i) {
      const revision = phrase + ' Revision ' + (i+warm+1) + '.'
      const body = source.replace(phrase, revision), contentHash = hash(body)
      fs.writeFileSync(path.join(root, file), body)
      db.transaction(() => {
        editDoc.run(symbol.docstring.replace(phrase, revision), symbol.id)
        editFile.run(contentHash, Buffer.byteLength(body), file)
      })()
      const {result:r, metrics:m} = await push()
      assert.deepEqual([r.filesPushed, r.unchanged, r.filesDeleted, r.edgesRestored], [1,267,0,57])
      assert.deepEqual([r.registry.filesPushed, r.registry.unchanged, r.registry.filesRemoved], [1,267,0])
      assert.deepEqual([m.graphReads,m.graphRows,m.registryReads,m.registryRows], [1,268,1,268])
      return {i, name, file, contentHash, edgesRestored:r.edgesRestored, ...m}
    },
    async verify() {
      const registry = RegistryStore.open(reg), markers = await store.getAllFiles()
      const receipts = await registry.getRegistryFiles(repo)
      const bodies = await store.getFileContents(markers.map(f => f.path))
      assert.deepEqual([markers.length, receipts.size, bodies.size], [268,268,268])
      for (const f of markers) {
        assert.equal(f.contentHash, writer.queries.getFileByPath(f.path).contentHash)
        assert.equal(bodies.get(f.path), fs.readFileSync(path.join(root, f.path), 'utf8'))
        assert.equal(hash(bodies.get(f.path)), f.contentHash)
        assert.equal(receipts.get(f.path), computeFingerprint(f.contentHash, f.extractorVersion, f.scipDocHash))
      }
      const jobs = await rows(catalog, 'SELECT job_id, state, epoch, target_sha FROM index_jobs WHERE repo_id=@repo ORDER BY epoch', {repo})
      assert.equal(jobs.length, n + warm + 1)
      for (const [i, job] of jobs.entries()) assert.deepEqual([job.state,job.epoch,job.target_sha], ['DONE',i+2,sha])
      assert.equal(await store.getMetadata('indexed_commit_sha'), sha)
      assert.equal(await store.getMetadata('writer_epoch:' + repo), String(jobs.at(-1).epoch))
      const record = await registry.getRepo(repo)
      assert.deepEqual([record.active_job_id, record.head_sha, record.writer_epoch], [null, sha, jobs.at(-1).epoch])
      const hashes = await compareGraph(db, graph)
      console.log(name, 'verified', jobs.length, 'DONE jobs, sources and receipts', markers.length, hashes)
      writer.close()
      await store.close()
      await registry.close()
      await graph.close()
      return {markers, hashes}
    }
  }
}

async function compareGraph(db, graph) {
  const checks = {}
  const nodes = 'id, kind, name, qualified_name, file_path, language, start_line, end_line, start_column, end_column, docstring, signature, visibility, is_exported, is_async, is_static, is_abstract, decorators, type_parameters, return_type, updated_at'
  const refs = 'from_node_id, reference_name, reference_kind, line, col, candidates, file_path, language, status, name_tail'
  for (const [table, remote, local=remote] of [
    ['nodes', 'SELECT '+nodes+' FROM nodes'],
    ['edges', 'SELECT id, target, kind, line, col, provenance, metadata, source_file_path FROM edges',
      'SELECT e.source, e.target, e.kind, e.line, e.col, e.provenance, e.metadata, n.file_path FROM edges e JOIN nodes n ON n.id=e.source'],
    ['unresolved_refs', 'SELECT '+refs+' FROM unresolved_refs']
  ]) {
    const tuples = records => records.map(r => JSON.stringify(Object.values(r).map(v => typeof v === 'boolean' ? Number(v) : v))).sort()
    const sqlite = db.prepare(local).all()
    // The baseline writer caps indexed identifiers at 2,000 UTF-8 bytes. One
    // 2,112-byte it.each() in Hono's linear router tests exercises that rule.
    if (table === 'unresolved_refs') {
      const { clampIndexedString } = require(base + '/db/spanner-store')
      const long = sqlite.filter(r => Buffer.byteLength(r.reference_name) > 2000)
      assert.equal(long.length, 1)
      long[0].reference_name = clampIndexedString(long[0].reference_name)
    }
    const actual = tuples(await rows(graph, remote)), expected = tuples(sqlite)
    assert.equal(actual.length, expected.length, table)
    for (let i=0; i<actual.length; i++) assert.equal(actual[i], expected[i], table + ' row ' + i)
    checks[table] = [actual.length, hash(actual.join('\n'))]
  }
  return checks
}

async function main() {
  await snapshot()
  const arms = {base:await variant('base', base, 'org/r49996'), candidate:await variant('candidate', candidate, 'org/r49997')}
  const times = {base:[], candidate:[]}
  fs.writeFileSync(output, '')
  for (let i=-warm; i<n; i++) {
    const pair = {}
    const order=(i%2 ? ['base','candidate'] : ['candidate','base'])
    for (const name of order) {
      pair[name] = await arms[name].edit(i)
      if (i>=0) times[name].push(pair[name].ms)
    }
    assert.equal(pair.base.contentHash, pair.candidate.contentHash)
    for (const sample of Object.values(pair)) fs.appendFileSync(output, JSON.stringify(sample)+'\n')
    if (i%10===0) console.log(i, pair.base.ms, pair.candidate.ms)
  }
  const expected = await arms.base.verify()
  assert.deepEqual(expected, await arms.candidate.verify())
  console.log('PASS paired pushes', n, 'candidate wins', times.base.filter((ms,i) => ms>times.candidate[i]).length)
  for (const [name, a] of Object.entries(times)) {
    a.sort((x,y) => x-y)
    console.log(name, 'p50 p95 p99 max ms', [.5,.95,.99,1].map(p => a[Math.ceil(n*p)-1]))
  }
  await catalog.close()
}
main().finally(() => client.close()).catch(err => {console.error(err); process.exit(1)})
