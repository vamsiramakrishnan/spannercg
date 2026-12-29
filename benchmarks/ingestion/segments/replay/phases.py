"""Attribute each millisecond in pushToSpanner once. Run next to report.py."""
import collections
import json
import os
from pathlib import Path

logs = Path(os.getenv('BENCH_RESULTS', Path(__file__).resolve().parent.parent / 'objlogs'))
rows = [json.loads(line) for line in (logs / 'final.jsonl').read_text().splitlines()]
assert len(rows) == 70
pairs = {(r['arm'], r['sha']): r for r in rows}
assert len(pairs) == len(rows)


def split(row):
    events = [(0, '', 0), (row['push'], '', 0)]
    for name, start, elapsed in row['spans']:
        assert 0 <= start <= start + elapsed <= row['push'] + 0.001
        events.extend([(start, name, 1), (start + elapsed, name, -1)])
    active = collections.Counter()
    result = collections.Counter()
    previous = 0
    for at, name, delta in sorted(events):
        keys = [key for key in active if active[key]]
        label = 'overlap' if len(keys) > 1 else keys[0] if keys else 'other'
        result[label] += at - previous
        active[name] += delta
        previous = at
    assert abs(sum(result.values()) - row['push']) < 0.001
    return result


def aggregate(group):
    result = {}
    for arm in ('base', 'candidate'):
        samples = [pairs[arm, r['sha']] for r in group]
        ms = collections.Counter()
        for sample in samples:
            ms.update(split(sample))
        result[arm] = {
            'ms': sum(r['ms'] for r in samples),
            'pushMs': sum(r['push'] for r in samples),
            'publicationBreakdownMs': dict(ms),
            'transactions': sum(r['transactions'] for r in samples),
            'graphBatchWrites': sum(r['graphRequests'] for r in samples),
            'estimatedMutationBytes': sum(r['publicationBytes'] for r in samples),
        }
    result['pairs'] = len(group)
    for field in ('ms', 'push'):
        result[field + 'Wins'] = sum(r[field] < pairs['base', r['sha']][field] for r in group)
    return result


updates = [r for r in rows if r['arm'] == 'candidate' and r['i']]
empty = [r for r in updates if r['segments']['added']==1]
changed = [r for r in updates if r['segments']['added']>1]
assert len(changed)+len(empty)==len(updates)==29
print(json.dumps({name:aggregate(group) for name, group in (
    ('updates', updates), ('content', changed), ('manifestOnly', empty),
    ('initial', [r for r in rows if r['arm']=='candidate' and not r['i']]))}, indent=2))
