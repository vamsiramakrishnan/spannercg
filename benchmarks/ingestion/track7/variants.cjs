// Compose a control or a candidate from independent opt-ins.
const variants = process.env.TRACK8_ARMS?.split(',')
if (variants && (variants.length !== 3 || new Set(variants).size !== 3)) throw Error('Choose three distinct variants')
function variant(i) {
  if (!variants) return {}
  const mode = variants[i], arm = mode === 'rows' ? mode : mode === 'v1' ? 'segments' : 'demand'
  const flags = mode.split('+')
  const block = flags.find(f => ['64','256','1024'].includes(f))
  const flag = name => flags.includes(name) ? '1' : '0'
  if (!flags.every(f => ['rows','v1','functions','small','columns','cache','digest','encode','parse','persist','direct',block].includes(f)))
    throw Error('Unknown variant '+mode)
  return {mode,arm,options:{
    SPANNERCG_BLOCK_KIB:block || '0',SPANNERCG_FRAGMENTS:block || flags.includes('columns')?'1':flag('small'),
    SPANNERCG_COLUMNS:flag('columns'),SPANNERCG_BLOCK_CACHE:flag('cache'),SPANNERCG_STORED_DIGEST:flag('digest'),
    SPANNERCG_DIRECT_CALLS:flag('direct'),SPANNERCG_PARALLEL_ENCODE:flag('encode'),SPANNERCG_PARALLEL:flag('parse'),SPANNERCG_PERSIST_FUNCTIONS:flag('persist'),
  }}
}
module.exports = {variant}
