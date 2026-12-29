const path = require('node:path');
process.env.SPANNERCG_RESOLVE_WORKERS="0";
const {CodeGraph} = require(path.resolve(process.argv[2]));
const root = path.resolve(process.argv[3]);
(async () => {
  const cg = CodeGraph.initSync(root);
  try {
    const result = await cg.indexAll();
    console.log(root,result.filesIndexed,result.filesErrored);
    if(!result.success || result.filesErrored) process.exitCode=1;
  } finally { cg.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
