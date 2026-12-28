"""Recompute nearest-rank milliseconds from the raw local samples."""
import json
from math import ceil
from pathlib import Path
import sys
import random

root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / 'samples'

def read(name):
    rows = [json.loads(line) for line in (root / (name + '.jsonl')).read_text().splitlines()]
    return [r for r in rows if r.get('i', 0) >= 0]

def report(label, rows, count, key='ms'):
    a = sorted(row[key] for row in rows)
    assert len(a) == count and all(row.get('ok', True) for row in rows)
    print(f'{label:26} {count:4}', *(f'{a[ceil(p*count)-1]:8.1f}' for p in (.5, .95, .99, 1)))

print(f'{"operation":26}    n      p50      p95      p99      max')
for name, n in [('reads', 268), ('symbols', 100), ('manifest', 150)]:
    rows = read(name)
    keys = []
    for variant in ('base', 'candidate'):
        part = [r for r in rows if r.get('variant', r.get('name')) == variant]
        if name == 'reads':
            cold = [r for r in part if r['mode'] == 'cold']
            assert len(cold) == 5
            if variant == 'candidate':
                assert all(r['calls'] == dict(getRepo=1, listRepos=0, getAllFiles=0, getFileByPath=1, startSearchShim=0) for r in cold)
            part = [r for r in part if r['mode'] == 'warm']
        keys.append([(r['i'], r['name'] if name == 'symbols' else r['file']) for r in part])
        report(f'{name} {variant}', part, n)
        if name == 'manifest':
            assert all(r['graphRows'] == r['registryRows'] == (2000 if variant == 'base' else 1) for r in part)
            for k in ('graphMs', 'registryMs'):
                report(f'{k} {variant}', part, n, k)
        if name == 'symbols':
            assert all(r['started'] == (variant == 'base') for r in part)
            report(f'first ranked {variant}', [r for r in part if r['firstRanked'] is not None], 20, 'firstRanked')
    assert keys[0] == keys[1] and [k[0] for k in keys[0]] == list(range(n))
for name, n in [('pooled', 200), ('status', 500), ('consumers', 400)]:
    report(name, read(name), n)

# Pair by edit, resampling both arms with the same indices. A single serial
# run has time correlations, so this is descriptive, not an SLO estimate.

rows = read('manifest')
pairs = [[r['ms'] for r in rows if r['name'] == k] for k in ('base', 'candidate')]
rng = random.Random(110)
ratios = []
for _ in range(4000):
    idx = rng.choices(range(150), k=150)
    a, b = (sorted(t[i] for i in idx)[148] for t in pairs)
    ratios.append(a / b)
ratios.sort()
print('Whole-push p99 ratio, exploratory paired bootstrap, 95%:', round(ratios[99], 2), round(ratios[3899], 2))
