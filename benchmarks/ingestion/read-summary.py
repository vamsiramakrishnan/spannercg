"""Combine the four alternating loopback probes. Fail on any payload or work mismatch."""
import json, math
from pathlib import Path

logs = Path(__file__).resolve().parents[1] / 'objlogs'
runs = [json.loads((logs / f'reader{suffix}.json').read_text()) for suffix in ('','-2','-3','-4')]
arms = ('base', 'candidate')
assert [r.get('swapped', False) for r in runs] == [False, True, False, True]
for op in ('incoming','outgoing','pending','exact','ranked'):
    samples = [run['operations'][op] for run in runs]
    assert len({(s['sha256'], s['hits']) for s in samples}) == 1
    assert all(s['base']['sqlCalls'] == s['candidate']['sqlCalls'] for s in samples)
    totals = {}
    for arm in arms:
        ms = sorted(t for s in samples for t in s[arm]['ms'])
        assert len(ms) == 800
        totals[arm] = {f'p{q}': round(ms[math.ceil(len(ms)*q/100)-1], 3) for q in (50,95,99)}
        totals[arm]['sqlCalls'] = sum(s[arm]['sqlCalls'] for s in samples)
    print(op, json.dumps(totals))
