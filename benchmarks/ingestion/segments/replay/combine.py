"""Merge two orderings only after confirming that all published payloads agree."""
import json
import math
import sys
from pathlib import Path

dirs=[Path(s) for s in sys.argv[1:]]
assert len(dirs)==2
summaries=[json.loads((d/'results.json').read_text()) for d in dirs]
raw=[[json.loads(s) for s in (d/'final.jsonl').read_text().splitlines()] for d in dirs]
assert [a[0]['arm'] for a in raw]==['base','candidate']
for i,(x,y) in enumerate(zip(*raw)):
    assert (x['name'],x['sha'],x['i'])==(y['name'],y['sha'],y['i'])
    assert x['arm']!=y['arm'] and x['remote']==y['remote']
    assert x['firstRead']['results']==y['firstRead']['results']
    assert x['repo']!=raw[1][i^1]['repo']
reads=[[json.loads(s) for s in (d/'final.jsonl.reads').read_text().splitlines()] for d in dirs]
assert len(reads[0])==len(reads[1])==972
assert all((x['name'],x['i'],x['op'],x['results'])==(y['name'],y['i'],y['op'],y['results']) for x,y in zip(*reads))
arms=('base','candidate')
report={}
for scope in ('overall','cold','updates','changed','unchanged'):
    data={metric:[sum(item[scope][arm][metric] for item in summaries) for arm in arms] for metric in (
        'ms','localMs','push','cpuMs','transactions','graphRequests','plannedBytes','publicationBytes',
        'firstReadMs','ingestAndFirstReadMs','ingestAndFirstReadCpuMs')}
    for metric in ('ms','push','plannedBytes','publicationBytes','ingestAndFirstReadMs'):
        x,y=data[metric]
        data[metric+'Gain']=x/y
    data['pairs']=sum(s[scope]['pairs'] for s in summaries)
    data['gains']=[s[scope]['gain'] for s in summaries]
    data['faster']=sum(s[scope]['faster'] for s in summaries)
    segments = [s[scope]['segments'] for s in summaries]
    data['segments'] = {k:sum(s[k] for s in segments) for k in
                        ('manifestBytes','added','addedBytes','active','activeBytes','manifestOnly')}
    data['segments']['sharing'] = {k:sum(s['sharing'][k] for s in segments) for k in segments[0]['sharing']}
    for k,v in (('activeBytes','addedBytes'),('active','added')):
        data['segments']['reused'+k[6:]] = data['segments'][k]-data['segments'][v]
    report[scope]=data
report['reads']={}
for op in summaries[0]['reads']:
    values=[]
    for arm in arms:
        if op=='fresh':
            times=sorted(r['firstRead']['ms'] for run in raw for r in run if r['arm']==arm)
        else:
            times=sorted(r['ms'] for run in reads for r in run if r['arm']==arm and r['op']==op)
        values.append(times)
    report['reads'][op]={'pairs':len(times),**{'p'+str(q):[v[math.ceil(q*len(v)/100)-1] for v in values] for q in (50,95,99)}}
report['endingInventories']=[s['endingInventory'] for s in summaries]
report['queryPairs']=sum(m['pairs'] for m in report['reads'].values())
report['pass']=all(s['pass'] for s in summaries)
print(json.dumps(report,indent=2))
