"""Summarize a completed paired replay. --gate fails on any measured regression."""
import json, math, sys
from collections import Counter
from pathlib import Path

logs = Path(__file__).resolve().parent.parent / 'objlogs'
def load(filename):
    return json.loads((logs / filename).read_text())
def lines(filename):
    return list(map(json.loads, (logs / filename).read_text().splitlines()))
def quantile(rows, q):
    return sorted(rows)[math.ceil(q * len(rows)) - 1]
def reduced(rows):
    return {**{k: sum(r[k] for r in rows) for k in (
        'ms','checkout','index','push','transactions','walWorkers','compilerCalls','cpuMs','graphGroups','registryGroups','graphRequests','registryRequests',
        'plannedBytes','publicationBytes','transactionRetries','sqlReads','restored')},
        'medianMs':quantile([r['ms'] for r in rows], .5),'p95Ms':quantile([r['ms'] for r in rows], .95),
        'localMs':sum(r['index']+r['checkout'] for r in rows),
        'gitBytes':sum(r['git']['bytes'] for r in rows), 'blobs':sum(r['git']['blobs'] for r in rows)}
def check(ok, msg):
    if not ok: raise ValueError(msg)

arms = ('base','candidate')
windows = json.loads(Path(__file__).with_name('revisions.json').read_text())
expected = {(name,i,sha,arm) for name,revs in windows.items() for i,sha in enumerate(revs) for arm in arms}
rows = lines('final.jsonl')
check(len(rows)==70 and {(r['name'],r['i'],r['sha'],r['arm']) for r in rows} == expected,'incomplete pairs')
def verify(r):
    check(len(r['remote'])==6 and r['ok'] and r['remote']==r['oracle'] and not (r['rebuild'] or r['transport'] or r['cross']),str(r['sha']))
    c=r['cost']
    check(c['graphTransactions']+c['registryTransactions']==r['transactions']==c['transactionAttempts']-r['transactionRetries'],'transaction counts')
    check(r['plannedBytes']==c['graphBatchBytes']+c['registryBatchBytes']+c['inlineGraphBytes'],'data mutation accounting')
    check(r['publicationBytes']==r['plannedBytes']+c['registryTxnBytes']+c['metadataBytes'],'publication accounting')
    check(bool(c['inlineGraphBytes'])==bool(c['inlineGraphCommits']),'inline commit accounting')
for r in rows: verify(r)
for arm_row in (r for r in rows if r['arm']=='base'):
    other=next(r for r in rows if r['arm']=='candidate' and r['name']==arm_row['name'] and r['i']==arm_row['i'])
    check(arm_row['normalized']==other['normalized'] and len(arm_row['normalized'])==6,'normalized digests')
    check(all(arm_row['remote'][k]==other['remote'][k] for k in arm_row['remote'] if k!='registry_files'),
          'different symbol IDs or payloads')
check('Verified 50000 populated repositories and 49988 neighbor sentinels' in (logs/'final.log').read_text(),'scope isolation')
results = {}
regressions = []
for name,predicate in [('overall',lambda r:True),('cold',lambda r:not r['i']),('updates',lambda r:r['i']),
                       ('changed',lambda r:r['i'] and r['changed']+r['deleted']),('unchanged',lambda r:r['i'] and not r['changed']+r['deleted'])]:
    group = [[r for r in rows if r['arm']==arm and predicate(r)] for arm in arms]
    check(len(group[0])==len(group[1]) and [r['sha'] for r in group[0]]==[r['sha'] for r in group[1]],name)
    a,b=map(reduced,group)
    leave_one_out=[(a['ms']-x['ms'])/(b['ms']-y['ms']) for x,y in zip(*group)]
    results[name]={'pairs':len(group[0]),'gain':a['ms']/b['ms'],'base':a,'candidate':b,
                   'transport':{arm:{k:sum(r['cost'][k] for r in g) for k in g[0]['cost']} for arm,g in zip(arms,group)},
                   'faster':sum(x['ms']>y['ms'] for x,y in zip(*group)),
                   'leaveOneOut':[min(leave_one_out),max(leave_one_out)]}
    regressions.extend(name+'.'+k for k,v in a.items() if b[k]>v)
last = [[r for r in rows if r['arm']==arm and r['i']==len(windows[r['name']])-1] for arm in arms]
results['sqliteBytes']=[sum(r['pages'] for r in group) for group in last]
if results['sqliteBytes'][1]>results['sqliteBytes'][0]:regressions.append('sqliteBytes')
def mutations(group):
    patches=[r['patch'] for r in group if r.get('patch')]
    tables=Counter()
    for r in group: tables.update(r['tables'])
    return {'bases':dict(Counter(p.get('fallback',p['base']) for p in patches)),
            'rows':{k:sum(p.get(k,0) for p in patches)
                    for k in ('beforeRows','afterRows','upserts','relocations','positionMaps','compactions','deletes','auxiliary','groups')},
            'sdk':{**{k:sum(r[k] for r in group) for k in ('mapWrites','mapBytes','identityWrites','runs')},
                   'coordinateUpdates':sum(tables['pool_'+t+'.update'] for t in ('nodes','edges','unresolved_refs'))},
            'plannedByTable':dict(tables)}
results['mutations']={}
for arm in arms:
    updates=[r for r in rows if r['arm']==arm and r['i']]
    focus=next(r for r in updates if r['sha']==windows['typescript'][1])
    results['mutations'][arm]={'updates':mutations(updates),'typescriptInsertion':{
        **mutations([focus]),'sha':focus['sha'],**{k:focus[k] for k in ('ms','push','plannedBytes','graphRequests','mappedSites','taggedSites','api')}}}
focus=results['mutations']['candidate']['typescriptInsertion']
check(focus['api']==results['mutations']['base']['typescriptInsertion']['api'],'fresh reader coverage differs')
check(focus['taggedSites'] and focus['mappedSites'] and focus['sdk']['mapWrites'],'position maps not exercised')
for arm in arms:
    updates=results['mutations'][arm]['updates']
    check(updates['rows']['relocations']==updates['sdk']['coordinateUpdates'],'update counter differs from SDK')
reads=lines('final.jsonl.reads')
operations = ('exact','ranked','callers','outgoing')
check(len(reads)==384 and {(r['name'],r['arm'],r['op'],r['i']) for r in reads} ==
      {(name,arm,op,i) for name in windows for arm in arms for op in operations for i in range(8)},'read coverage')
results['reads']={}
results['readCalls']={}
for op in operations:
    a,b = [[r for r in reads if r['arm']==arm and r['op']==op] for arm in arms]
    check(len(a)==len(b)==48,op)
    for x,y in zip(a,b):
        check((x['name'],x['i'])==(y['name'],y['i']),op)
        check(x['results']==y['results'] and x['count']==y['count'],str((op,x['name'])))
    for method in ('sql','native'):
        key=op+'.'+method
        totals=[sum(r[method] for r in arm) for arm in [a,b]]
        results['readCalls'][key]=totals
        if totals[1]>totals[0]:regressions.append(key)
    for q in (.5,.95,.99):
        label=op+'.p'+str(round(q*100))
        ms=[quantile([r['ms'] for r in arm],q) for arm in [a,b]]
        results['reads'][label]=ms
        if ms[1]>ms[0]:regressions.append(label)
def emit(scope):
    results['scope']=scope
    results['regressions']=regressions
    results['pass']=not regressions and all(results[k]['gain']>=100 for k in ('overall','cold','updates','changed'))
    print(json.dumps(results,indent=2))
    if '--gate' in sys.argv and not results['pass']: sys.exit(1)
if '--serial' in sys.argv:
    emit('serial replay and reads only')
    sys.exit(0)

supplement = lines('extended.jsonl')
check(len(supplement)==2 and {r['arm'] for r in supplement}==set(arms) and
      all(r['sha']==windows['typescript'][-1] and r['remote']['files'][0]==7 for r in supplement),'supplement')
for r in supplement: verify(r)
proof=load('typescript-proof.json')
check(len(proof['verified'])==4 and len(proof['results'])==4 and proof['sha']==windows['typescript'][-1],'missing TS audit')
for r in rows + supplement:
    if r['sha']==proof['sha']:
        check(any(d['arm']==r['arm'] and d['digest']==r['remote'] for d in proof['results']),'TS binding proof differs from measured graph')
for r in proof['results']:
    check(r['counts']['unresolved' if r['files']==5 else 'exact']==10,'api.close')
audit=load('audit.json')
check(audit['sha']==proof['sha'] and audit['typescript']==proof['typescript'],'audit environment')
wide=audit['slices'][-1]
check(wide['comparable']==len(wide['rows'])==7901,'coverage')
check(all(r['final']['status']!='disagreed' and (r['previous']['status']!='matched' or r['final']['status']=='matched') for r in wide['rows']),'binding regression')
check(sum(r['expected']['inGraph'] and r['final']['status']=='matched' for r in wide['rows'])>=4610,'missing exact targets')
results['compiler']=wide['counts']
results['recoveryStages']=[json.loads(line)['stage'] for line in (logs/'recovery.log').read_text().splitlines()
                           if line.startswith('{"stage":')]
fleet=lines('fleet.jsonl')
check([r['workers'] for r in fleet]==[1,3] and len(fleet[0]['final'])==3 and fleet[0]['final']==fleet[1]['final'],'fleet mismatch')
for run in fleet:
    check(run['steps']==15 and sorted(c['revision'] for c in run['commits'])==
          sorted(sha for n in ['hono','guava','kubernetes'] for sha in windows[n]),'fleet coverage')
for sha,digest in fleet[0]['final']:
    check(next(r for r in rows if r['arm']=='candidate' and r['sha']==sha)['remote']==digest,'fleet differs from serial oracle')
results['fleetMs']=[r['ms'] for r in fleet]
if fleet[1]['ms']>fleet[0]['ms']:regressions.append('fleet')
recovery=(logs/'recovery.log').read_text().splitlines()
check(len(set(results['recoveryStages']))==14 and any(r.startswith('PASS ') for r in recovery),'recovery')
emit('serial, compiler, fleet and recovery')
