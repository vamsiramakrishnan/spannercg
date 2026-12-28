// Node 24+ and the TypeScript bundled in the supplied SpannerCG checkout.
const fs = require('node:fs')
const crypto = require('node:crypto')
const path = require('node:path')
const cp = require('node:child_process')
const ts = require(require.resolve('typescript', { paths: [path.resolve(process.argv[2])] }))
const hash = input => crypto.createHash('sha256').update(input).digest('hex')
const options = {
  noEmit: true, strict: true, skipLibCheck: true, types: [], allowImportingTsExtensions: true,
  target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
}
function checkout(name, revision) {
  const source = path.resolve(process.argv[3], name + '-wide')
  const destination = fs.mkdtempSync(path.resolve('./bench-'))
  const archive = cp.execFileSync('git', ['archive', '--format=tar', revision], { cwd: source, maxBuffer: 128 << 20 })
  cp.execFileSync('tar', ['-xf', '-'], { cwd: destination, input: archive })
  return destination
}
function diagnostics(p, file) {
  return [...p.getSyntacticDiagnostics(file),...p.getSemanticDiagnostics(file)]
}
module.exports = { ts, options, checkout, hash, diagnostics }
