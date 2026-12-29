"""Combine four primary or two supplemental alternating loopback probes. Optionally gate all warmed quantiles."""
import json, math, sys
from pathlib import Path

logs = Path(__file__).resolve().parents[1] / 'objlogs'
suffixes = ('', '-2', '-3', '-4')
if '--supplemental' in sys.argv:
    logs /= 'supplemental'
    suffixes = ('', '-2')
runs = [json.loads((logs / f'reader{suffix}.json').read_text()) for suffix in suffixes]
arms = ('base', 'candidate')
assert [r.get('swapped', False) for r in runs] == [False, True] * (len(suffixes) // 2)
assert all(r['patch']['candidate']['positionMaps'] == 1 and
           r['patch']['candidate']['relocations'] == 0 for r in runs)
print('coldIncoming',json.dumps([r['cold'] for r in runs]))
slower = []
fresh={}
for arm in arms:
    probes=[r for run in runs for r in run['fresh'] if r['arm']==arm]
    assert len(probes)==20*len(runs)
    ms=sorted(r['ms'] for r in probes)
    fresh[arm]={f'p{q}': ms[math.ceil(len(ms)*q/100)-1] for q in (50,95,99)}
    fresh[arm]['sqlCalls']=sum(r['sqlCalls'] for r in probes)
print('fresh',json.dumps(fresh))
slower.extend('fresh.'+q for q in ('p50','p95','p99') if fresh['candidate'][q]>fresh['base'][q])
for op in ('incoming','outgoing','pending','exact','ranked'):
    samples = [run['operations'][op] for run in runs]
    assert len({(s['sha256'], s['hits']) for s in samples}) == 1
    assert all(s['base'][k] == s['candidate'][k] for s in samples for k in ('sqlCalls','nativeCalls'))
    totals = {}
    for arm in arms:
        ms = sorted(t for s in samples for t in s[arm]['ms'])
        assert len(ms) == 200 * len(suffixes)
        totals[arm] = {f'p{q}': ms[math.ceil(len(ms)*q/100)-1] for q in (50,95,99)}
        for k in ('sqlCalls','nativeCalls'):
            totals[arm][k] = sum(s[arm][k] for s in samples)
    print(op, json.dumps(totals))
    slower += [op+'.'+q for q in ('p50','p95','p99') if totals['candidate'][q] > totals['base'][q]]
print('slower',json.dumps(slower))
if '--gate' in sys.argv and slower:
    raise SystemExit(1)
