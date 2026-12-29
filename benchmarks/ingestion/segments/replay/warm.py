"""Secondary analysis after dropping the first iteration on each terminal reader."""
import json
import math
from pathlib import Path

observations = []
for directory in ('results', 'reversed'):
    with (Path(directory) / 'final.jsonl.reads').open() as f:
        observations.extend(json.loads(line) for line in f)
report = {}
for op in ('exact', 'ranked', 'callers', 'outgoing'):
    group = [row for row in observations if row['op'] == op and row['i'] >= 1]
    arms = [sorted(r['ms'] for r in group if r['arm'] == arm) for arm in ('base', 'candidate')]
    assert len(arms[0]) == len(arms[1]) == 228
    report[op] = {'pairs': len(arms[0]), **{
        f'p{p}': [v[math.ceil(len(v)*p/100)-1] for v in arms] for p in (50, 95, 99)
    }}
print(json.dumps(report, indent=2))
