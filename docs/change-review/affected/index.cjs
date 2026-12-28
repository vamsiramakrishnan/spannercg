process.env.SPANNERCG_RESOLVE_WORKERS = "0";
const fs = require('node:fs');
const path = require('node:path');
const { CodeGraph } = require(path.resolve(process.env.BASE_DIST || 'spannercg/dist'));
const key = process.argv[2];
const root = path.resolve('cases', key);
(async () => {
 const graph = CodeGraph.initSync(root);
 try {
   const result = await graph.indexAll();
   const stats = await graph.getStats();
   fs.writeFileSync('cases/'+key+'-index.json', JSON.stringify({result, stats}, null, 2));
   console.log(key, result.success, result.filesDiscovered, result.filesIndexed, result.filesErrored,stats.nodeCount, stats.edgeCount);
   if (!result.success || result.filesErrored) process.exitCode = 1;
 } finally { graph.close() }
})();
