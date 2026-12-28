"""Compare MCP results from upstream and patched builds, independently of the response formatter."""
import hashlib
import json
import re
import statistics
import sys
from pathlib import Path
import tiktoken

enc = tiktoken.get_encoding('o200k_base')

def count(text):
    return len(enc.encode_ordinary(text))

def read(filename):
    rows, schema = {}, {}
    for record in map(json.loads, Path(filename).read_text().splitlines()):
        if 'schema' in record:
            schema.setdefault(record['repo'], {})[record['schema']] = count(record['content'])
        else:
            rows[record['repo'], record['name']] = record
    return rows, schema

def score(target, text):
    body = re.search(r'(?m)^'+re.escape(target['expected'])+r'(?=\n|$)', text)
    exact = False
    if body:
        headers = re.findall(r'(?m)^\*\*`([^`]+)`\*\* —|^\*\*Location:\*\* (.*?):[0-9]+', text[:body.start()])
        exact = bool(headers and ''.join(headers[-1]) == target['path'])
    prefix = f"- `{target['name']}` ({target['path']}:{target['start']})"
    hint = next((line for line in text.splitlines() if line.startswith(prefix)
                 and ('; tests: ' in line or '; tested via callers: ' in line)), None)
    return dict(tokens=count(text), hit=exact, test_hint=hint, sha256=hashlib.sha256(text.encode()).hexdigest())

base, before = read(sys.argv[1])
patched, after = read(sys.argv[2])
assert base.keys() == patched.keys() and len(base)==96
cases = []
for key,target in base.items():
    newer = patched[key]
    assert target['expected']==newer['expected']
    for arm in ['explore','one','node']:
        assert target['output'][arm] == newer['output'][arm], (key,arm)
    row = {k:v for k,v in target.items() if k not in ('expected','output')}
    for arm,text in newer['output'].items():
        row[arm] = score(target,text)
    if row['explore']['test_hint']:
        assert row['explore']['test_hint'] == row['focus']['test_hint']
    cases.append(row)
print('upstream',before,'patched',after)
print('repo arm lookups tokens median hits test_hints')
for repo in [*before,'all']:
    for arm in ['explore','one','node','focus']:
        data = [r[arm] for r in cases if r['repo']==repo or repo=='all']
        counts = [r['tokens'] for r in data]
        print(repo, arm, len(data), sum(counts), statistics.median(counts),
              sum(x['hit'] for x in data), sum(x['test_hint'] is not None for x in data))
print('Focused results smaller', sum(r['focus']['tokens']<r['explore']['tokens'] for r in cases))
print('288 control responses unchanged. All target test hints preserved.')
Path('lookup.json').write_text(json.dumps(dict(upstream=before,patched=after,cases=cases),indent=2))
