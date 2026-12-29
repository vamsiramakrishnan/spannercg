"""Verify ordered replay and latencies, then report performance. --gate is strict."""
import collections
import gzip
import json
import os
import math
import sys
from pathlib import Path

folder = Path(__file__).resolve().parent
logs = Path(os.getenv('BENCH_RESULTS', folder.parent / 'objlogs'))
windows = json.loads((folder / 'revisions.json').read_text())
arms = ('base', 'candidate')
assert 'Verified 50000 populated repositories and 49988 neighbor sentinels' in (logs / 'final.log').read_text()


def load(name):
    return [json.loads(s) for s in (logs / name).read_text().splitlines()]


def quantile(rows, p):
    return sorted(rows)[math.ceil(p * len(rows)) - 1]


def pairs(rows, keys, expected):
    keyed = {(tuple(r[k] for k in keys), r['arm']): r for r in rows}
    assert len(keyed) == len(rows) == len(expected)*2
    return [[keyed[k, arm] for arm in arms] for k in expected]


def stats(rows):
    return {
        **{k: sum(r[k] for r in rows) for k in (
            'ms', 'checkout', 'index', 'push', 'transactions', 'walWorkers', 'compilerCalls', 'cpuMs',
            'graphGroups', 'registryGroups', 'graphRequests', 'registryRequests', 'plannedBytes',
            'publicationBytes', 'transactionRetries')},
        'localMs': sum(r['index']+r['checkout'] for r in rows),
        'pushSdkReads': sum(r['sdk']['sql']+r['sdk']['native'] for r in rows),
        'gitBytes': sum(r['git']['bytes'] for r in rows),
        'blobs': sum(r['git']['blobs'] for r in rows),
        'medianMs': quantile([r['ms'] for r in rows], .5),
        'p95Ms': quantile([r['ms'] for r in rows], .95),
        'firstReadMs': sum(r['firstRead']['ms'] for r in rows),
        'firstReadCpuMs': sum(r['firstRead']['cpuMs'] for r in rows),
        'ingestAndFirstReadMs': sum(r['ms'] + r['firstRead']['ms'] for r in rows),
        'ingestAndFirstReadCpuMs': sum(r['cpuMs'] + r['firstRead']['cpuMs'] for r in rows),
    }


def segment_stats(rows):
    segs = [r['segments'] for r in rows]
    return {
        **{k: sum(s[k] for s in segs) for k in ('manifestBytes', 'added', 'addedBytes', 'active', 'activeBytes')},
        'byType': {kind: {k: sum(s['data'][kind][k] for s in segs) for k in ('active', 'added', 'bytes')}
                   for kind in ('graph', 'sites', 'body')},
        'manifestOnly': sum(s['added'] == 1 for s in segs),
        'sharing': {k:sum(r['sharing'][k] for r in rows) for k in rows[0]['sharing']},
    }


def check_rows(group):
    for x, y in group:
        assert x['remote'] == y['remote'] and x['normalized'] == y['normalized']
        s = y['segments']
        assert s['added'] == y['tables']['pool_graph_segments.insertOrUpdate']
        if 'reply' in y:
            assert y['reply']['inserted'] == s['added'] and y['reply']['root'] == s['root']
            assert y['reply']['reused'] == s['active']-s['added']
        assert s['addedBytes'] <= y['plannedBytes']
        assert s['retainedBytes'] >= s['activeBytes'] >= s['addedBytes'] >= s['manifestBytes'] > 0
        for r in (x, y):
            assert len(r['remote']) == 6 and r['ok'] and r['remote'] == r['oracle']
            assert not (r['rebuild'] or r['transport'] or r['cross'])
            c = r['cost']
            assert c['graphTransactions']+c['registryTransactions'] == r['transactions'] == c['transactionAttempts']-r['transactionRetries']
            assert r['plannedBytes'] == c['graphBatchBytes']+c['registryBatchBytes']+c['inlineGraphBytes']
            assert r['publicationBytes'] == r['plannedBytes']+c['registryTxnBytes']+c['metadataBytes']
            assert bool(c['inlineGraphBytes']) == bool(c['inlineGraphCommits'])


observations = pairs(load('final.jsonl'), ('name','i','sha'),
                     [(name,i,sha) for name,revs in windows.items() for i,sha in enumerate(revs)])
check_rows(observations)
for name in windows:
    segs = [y['segments'] for x,y in observations if y['name']==name]
    for k,v in (('addedBytes', 'retainedBytes'), ('added', 'retained')):
        assert sum(s[k] for s in segs) == segs[-1][v]

results = {}
regressions = []
for scope, keep in [('overall', lambda r:True), ('cold', lambda r:not r['i']), ('updates',lambda r:r['i']),
                    ('changed',lambda r:r['i'] and r['changed']+r['deleted']),
                    ('unchanged',lambda r:r['i'] and not r['changed']+r['deleted'])]:
    selected = [(x,y) for x,y in observations if keep(x)]
    group = list(zip(*selected))
    a,b = map(stats,group)
    per_call = {arm:{k:sum(r['cost'][k] for r in g) for k in g[0]['cost']} for arm,g in zip(arms,group)}
    tables = {arm:dict(sum([collections.Counter(r['tables']) for r in g],collections.Counter())) for arm,g in zip(arms,group)}
    loo = [(a['ms']-x['ms']) / (b['ms']-y['ms']) for x,y in selected]
    results[scope] = {'pairs':len(selected),'gain':a['ms']/b['ms'],'base':a,'candidate':b,
                      'withFirstReadGain':a['ingestAndFirstReadMs']/b['ingestAndFirstReadMs'],
                      'transport':per_call,'tables':tables,'segments':segment_stats(group[1]),
                      'faster':sum(x['ms']>y['ms'] for x,y in selected),
                      'leaveOneOut':[min(loo),max(loo)]}
    regressions += [scope+'.'+k for k,v in a.items() if b[k]>v]

last = [(x,y) for x,y in observations if x['i']==len(windows[x['name']])-1]
results['sqliteBytes'] = [sum(r['pages'] for r in group) for group in zip(*last)]
results['endingSnapshotSqliteBytes'] = sum(y['snapshotPages'] for x,y in last)
results['peakSingleSnapshotSqliteBytes'] = max(y['snapshotPages'] for x,y in observations)
results['endingInventory'] = {k:sum(y['segments'][k] for x,y in last) for k in ('retainedBytes','activeBytes','active','retained')}
if results['sqliteBytes'][1] > results['sqliteBytes'][0]:
    regressions.append('sqliteBytes')

operations = ('exact','ranked','callers','outgoing')
warm = pairs(load('final.jsonl.reads'), ('name','op','i'),
             [(name,op,i) for name in windows for op in operations for i in range(20)] + [(name,'firstExact',-1) for name in windows])
results['reads'] = {}
for op in ('fresh','firstExact',*operations):
    samples = ([(x['firstRead'], y['firstRead']) for x,y in observations] if op == 'fresh'
                else [(x,y) for x,y in warm if x['op']==op])
    for x,y in samples:
        assert x['results'] == y['results'] and x['count'] == y['count'], (op,x.get('name'),x.get('i'))
    group = list(zip(*samples))
    info = {k:[sum(r[k] for r in g) for g in group] for k in ('sql','native','ms')}
    for p in (.5,.95,.99):
        info['p'+str(round(100*p))] = [quantile([r['ms'] for r in g],p) for g in group]
    regressions += [op+'.'+k for k,(a,b) in info.items() if b>a]
    info['pairs'] = len(samples)
    results['reads'][op] = info

if '--proof' in sys.argv:
    supplement = pairs(load('extended.jsonl'), ('name','sha'), [('typescript',windows['typescript'][-1])])
    check_rows(supplement)
    proof = json.loads((logs/'typescript-proof.json').read_text())
    assert len(proof['verified']) == len(proof['results']) == 4
    for group in (observations,supplement):
        for r in next(pair for pair in group if pair[0]['sha']==proof['sha']):
            assert any(d['arm']==r['arm'] and d['digest']==r['remote'] for d in proof['results'])
    assert all(r['counts']['unresolved' if r['files']==5 else 'exact']==10 for r in proof['results'])
    results['compilerChecks'] = proof['verified']
    with gzip.open(logs/'audit.json.gz','rt') as f:
        audit = json.load(f)
    assert audit['sha']==proof['sha'] and audit['typescript']==proof['typescript']
    wide = audit['slices'][-1]
    assert wide['comparable']==len(wide['rows'])==7901
    assert all(r['final']['status']!='disagreed' and r['final']['status']==r['previous']['status'] for r in wide['rows'])
    assert sum(r['expected']['inGraph'] and r['final']['status']=='matched' for r in wide['rows'])>=4610
    results['compilerAudit'] = wide['counts']
results['regressions'] = regressions
results['pass'] = not regressions and all(results[k]['gain']>=100 for k in ('overall','cold','updates','changed'))
print(json.dumps(results, indent=2))
if '--gate' in sys.argv and not results['pass']:
    sys.exit(1)
