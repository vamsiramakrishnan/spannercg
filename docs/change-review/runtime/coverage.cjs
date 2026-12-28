const {Session} = require('node:inspector/promises');
(async () => {
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.startPreciseCoverage', {callCount:true, detailed:false});
  require('./' + process.argv[1]);
  const {result} = await session.post('Profiler.takePreciseCoverage');
  const file = result.find(f => f.url.endsWith('/src/parsers/enum.js'));
  const parser = file?.functions.find(f => f.functionName === 'parseEnumDef');
  console.log('parseEnumDef', parser?.ranges[0].count ?? 0);
  await session.post('Profiler.stopPreciseCoverage');
  session.disconnect();
})();
