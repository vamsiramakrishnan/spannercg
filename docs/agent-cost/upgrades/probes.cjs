/** Exercise the patched dependency on disk, independently of verify-change. */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {createRequire} = require('node:module');
const ts = require(path.resolve(process.argv[2], 'node_modules/typescript'));
const name = process.argv[3];
const fixed = process.argv[4] === 'after';
const file = name === 'zod' ? 'src/parsers/enum.ts' : 'src/index.ts';
const run = createRequire(path.resolve('package.json'));
const {outputText} = ts.transpileModule(fs.readFileSync(file,'utf8'), {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}
});
fs.writeFileSync('probe.cjs', outputText);
if (name === 'zod') {
  const z = run('zod');
  const {parseEnumDef} = run('./probe.cjs');
  const def = z.enum(['fast','safe'])._def;
  Object.freeze(def.values);
  const schema = parseEnumDef(def);
  assert.deepEqual(schema,{type:'string',enum:['fast','safe']});
  if (fixed) {
    schema.enum.push('new');
    assert.deepEqual(def.values,['fast','safe']);
  } else {
    assert.throws(()=>schema.enum.push('new'),TypeError);
  }
} else if (!fixed) {
  assert.throws(()=>run('./probe.cjs'),/Class extends value .* is not a constructor or null/);
} else {
  const {ResolveCache, ChildrenCache, PathScurry} = run('./probe.cjs');
  const cache = new ResolveCache();
  cache.set('dir','file');
  assert.equal(cache.get('dir'),'file');
  const children = new ChildrenCache();
  children.set('root', ['child']);
  assert.deepEqual(children.get('root'),['child']);
  assert.equal(new PathScurry().resolve('src','index.ts'),path.resolve('src','index.ts'));
}
