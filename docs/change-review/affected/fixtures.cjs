const fs = require('node:fs');
for (const mode of ['overlap', 'islands']) {
  const dir = 'cases/' + mode;
  fs.mkdirSync(dir, {recursive:true});
  const out = (file, body) => fs.writeFileSync(dir + '/' + file, body + '\n', {flag:'wx'});
  const imports = [], calls = [];
  for (let i=0; i<256; i++) {
    const name = 'calculate' + i;
    const stmt = 'import {' + name + '} from "./lib' + i + '";';
    const call = name + '()';
    imports.push(stmt);
    calls.push(call);
    out('lib'+i+'.ts','export function ' + call + '{return '+i+';}');
    const [imp, expr] = mode==='overlap' ? ['import {aggregate} from "./hub";','aggregate()'] : [stmt,call];
    out('app'+i+'.ts',imp+'\nexport function checkout'+i+'(){return '+expr+';}');
    out('app'+i+'.test.ts','import {checkout'+i+'} from "./app'+i+'";\nexport function testOrder'+i+'(){return checkout'+i+'();}');
  }
  if (mode==='overlap') out('hub.ts',imports.join('\n')+'\nexport function aggregate(){return '+calls.join('+')+';}');
}
