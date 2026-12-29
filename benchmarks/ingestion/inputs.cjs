const path = require('node:path')
const fs = require('node:fs')
const {execFileSync} = require('node:child_process')
const sources = require('./sources.json').repositories
const git = (root,...args) => execFileSync('git',['-C', root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
const collect = 'guava/src/com/google/common/collect/'
const test = 'guava-tests/test/com/google/common/collect/'
const plans = {
  helpers: [11,'src/helper/route/index.ts','src/helper/ssg/ssg.ts','src/utils/stream.ts',
    'src/middleware/trailing-slash/index.ts','adapters/aws-lambda/src/handler.ts','src/middleware/etag/index.ts',
    'src/helper/accepts/accepts.ts','src/helper/proxy/index.ts','src/helper/handler/define-handler.ts','package.json'],
  hono: [8,'src/router/linear-router/','src/router.ts','src/adapter/bun/','adapters/ant/',
    'src/jsx/dom/render.ts','src/jsx/dom/index.test.tsx','src/utils/body.ts','src/utils/body.test.ts','package.json'],
  zod: [4,'packages/zod/src/v4/core/util.ts','packages/zod/src/v4/core/schemas.ts','packages/zod/src/v4/core/serialize.ts',
    'packages/zod/src/v4/classic/deserialize.ts','packages/zod/src/v4/mini/deserialize.ts',
    'packages/zod/src/v4/classic/tests/serialize.test.ts','packages/zod/src/v4/classic/tests/string.test.ts','packages/zod/src/v4/classic/tests/catch.test.ts','package.json'],
  typescript: [2,'packages/typescript/src/api/syncChannel.ts','packages/typescript/test/sync/api.test.ts','packages/typescript/test/sync/syncChannel.test.ts','packages/typescript/test/async/api.test.ts','tsc/internal/ls/completions.go'],
  kubernetes: [2,'cmd/kubeadm/app/util/files/','test/e2e/network/isolated.go','test/e2e_node/network_isolated_test.go'],
  guava: [2,collect+'RegularImmutableMap.java',collect+'ImmutableMap.java',collect+'SwarTables.java',test+'Immutable*Set*Test.java'],
}
function input(name) {
  const source=sources.find(r=>r.path===(name==='helpers'?'hono':name))
  const tip=name==='helpers'?'09f1732f015f9172f7f66743a001f3e8531880ad':source.previous_baseline_commit||source.head
  const [depth,...patterns]=plans[name], mirror=path.resolve(__dirname,'../corpus',source.path)
  const revs=git(mirror,'rev-list','--first-parent','--max-count='+(depth+1),tip).split('\n').reverse()
  if(revs.length!==depth+1) throw Error('Incomplete history for '+name)
  return {name,mirror,patterns,revs}
}
function prepare(input,root) {
  fs.mkdirSync(root,{recursive:true})
  git(root,'init','--quiet')
  fs.writeFileSync(root+'/.git/objects/info/alternates',input.mirror+'/.git/objects\n')
  if (fs.existsSync(input.mirror+'/.git/shallow')) fs.copyFileSync(input.mirror+'/.git/shallow',root+'/.git/shallow')
  fs.writeFileSync(root+'/.git/patterns.json',JSON.stringify(input.patterns))
}
function checkout(root,sha) {
  const patterns=JSON.parse(fs.readFileSync(root+'/.git/patterns.json'))
  const names=execFileSync('git',['-C',root,'ls-tree','-r','--name-only','-z',sha],{maxBuffer:128<<20,encoding:'utf8'})
    .split('\0').filter(f=>patterns.some(p=>p.endsWith('/')?f.startsWith(p):path.matchesGlob(f,p)))
  if(!names.length) throw Error('Empty checkout')
  // Disposable index contains exactly the selected Git blobs. Keep the real commit and ancestry.
  for(const f of git(root,'ls-files','-z').split('\0').filter(Boolean)) fs.unlinkSync(path.join(root,f))
  git(root,'read-tree','--empty')
  git(root,'update-ref','HEAD',sha)
  git(root,'checkout','-q',sha,'--',...names)
  if(git(root,'rev-parse','HEAD')!==sha)throw Error('Unexpected HEAD')
}
module.exports={input,prepare,checkout,plans,git}
