"""Validate the actual CLI payloads against physical swaps and report measured work."""
from collections import Counter
import json
from pathlib import Path
import sys
import statistics
import tiktoken

enc = tiktoken.get_encoding('o200k_base')
def tokens(s):
    return len(enc.encode_ordinary(s))

def read(label):
    return json.loads(Path(label+'.json').read_text())

def compact(obj):
    return json.dumps(obj,ensure_ascii=False,separators=(',',':'))

def expand(c):
    if 'diagnosticGroups' in c:
        assert 'diagnostics' not in c
        diagnostics={}
        for g in c.pop('diagnosticGroups'):
            assert set(g)=={'code','message','sites'} and g['sites']
            for i,file,row,column in g['sites']:
                assert i not in diagnostics
                d=dict(code=g['code'],message=g['message'],file=file,line=row,column=column)
                diagnostics[i]={k:v for k,v in d.items() if v is not None}
        c['diagnostics']=[diagnostics[i] for i in range(len(diagnostics))]
    return c

oracle = {(r['folder'], r['version']):r for r in read('oracle')}
assert len(oracle)==16
for r in oracle.values():
    assert r['status'] == ('unknown' if r['before']['diagnostics'] else
                           'regression' if r['after']['diagnostics'] else 'clean')
assert oracle['work/case3','3.23.3']['status']=='clean'
probes = read('probes')
assert len(probes)==4 and all(p['matched'] for p in probes)
probe_keys={(p['folder'],p['version']) for p in probes}
assert probe_keys=={('work/case0','9.1.1'),('work/case0-fixed','9.1.1'),
                    ('work/case3','3.23.5'),('work/case3-fixed','3.23.5')}
for p in probes:
    test = oracle[p['folder'],p['version']]
    assert (p['phase']=='before') == bool(test['after']['diagnostics'])
    assert test['status'] in (['regression'] if p['phase']=='before' else ['clean','unknown'])
verified = sum(r['phase']=='after' for r in probes)
assert verified==2
summary = dict(verified_repairs=verified,types_only_states=dict(Counter(row['status'] for row in oracle.values())),
    shown_diagnostics=sum(len(r['before']['diagnostics'] or r['after']['diagnostics']) for r in oracle.values()),
    physical_swap_ms=round(sum(r['after']['tsc_ms'] for r in oracle.values()),2),
    physical_baseline_ms=round(sum({r['folder']:r['before']['tsc_ms'] for r in oracle.values()}.values()),2),
    probe_ms=round(sum(r['wall_ms'] for r in probes),2))
ref = None
summary['arms']={}
for label in sys.argv[1:]:
    calls = read(label)
    originals={}
    total=0
    pair=0
    mini=0
    for call in calls:
        states = [oracle[call['folder'],v]['status'] for v in call['versions']]
        assert call['rc'] == (1 if 'regression' in states else 2 if 'unknown' in states else 0)
        total += tokens(call['stdout'])
        reports = json.loads(call['stdout'])
        mini += tokens(compact(reports))
        if not isinstance(reports,list):
            reports=[reports]
        assert len(reports)==len(call['versions'])
        for report, version in zip(reports,call['versions']):
            assert report['typescript']=='5.9.3' and report['candidate']['version']==version
            assert len(report['consumers'])==1
            key=(call['folder'],version)
            if key in probe_keys:
                pair += tokens(compact(report))
            assert key not in originals
            check=oracle[key]
            assert ('diagnosticGroups' in report['consumers'][0]) == label.startswith('grouped')
            c=expand(report['consumers'][0])
            report['consumers']=[c]
            assert c['status']==check['status'], (key,c['status'],check['status'])
            expected = check['before']['diagnostics'] or check['after']['diagnostics']
            assert c['diagnostics']==expected, (key,c['diagnostics'][:1],expected[:1])
            assert c['plan']['fullCI'] and c['plan']['graph']=='missing'
            if c['status']=='clean':
                assert not check['before']['diagnostics'] and not check['after']['diagnostics']
            originals[key]=report
    assert originals.keys()==oracle.keys()
    if ref is None:
        ref=originals
    else:
        assert originals==ref, [k for k in ref if ref[k]!=originals[k]]
    wall=sum(c['wall_ms'] for c in calls)
    cpu=sum(c['cpu_ms'] for c in calls)
    summary['arms'][label]=dict(calls=len(calls),exact_reports=len(originals),false_cleans=0,
        stdout_tokens=total,minified_tokens=mini,repair_4_standalone_minified=pair,wall_ms=round(wall,2),cpu_ms=round(cpu,2),
        stdout_tokens_per_repair=total/verified,minified_tokens_per_repair=mini/verified,
        cpu_sec_per_repair=round(cpu/1000/verified,3),wall_sec_per_repair=round(wall/1000/verified,3))
for prefix in ['base','grouped']:
    rows=[v for k,v in summary['arms'].items() if k in (prefix+'1',prefix+'2')]
    if len(rows)==2:
        assert rows[0]['stdout_tokens']==rows[1]['stdout_tokens']
        assert rows[0]['minified_tokens']==rows[1]['minified_tokens']
        summary[prefix+'_mean'] = {k.replace('_ms','_s'):round(statistics.mean(r[k] for r in rows)/1000,3)
                                   for k in ['cpu_ms','wall_ms']}
api=['base','batch','base2','batch2']
if all(Path(f'api-{arm}.json').exists() for arm in api):
    for arm in api:
        assert sum(r['checks'] for r in read('api-'+arm))==len(oracle)
    summary['single_process_s'] = {arm:{key[:-3]:round(sum(r[key] for r in read('api-'+arm))/1000,3)
                                           for key in ['cpu_ms','wall_ms']} for arm in api}
print(json.dumps(summary,indent=2))
