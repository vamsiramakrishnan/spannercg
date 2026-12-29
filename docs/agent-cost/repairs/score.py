"""Count serialized event tokens. No model invocations, cache assumptions or billed rates."""
from pathlib import Path
import collections, hashlib, json, sys, tiktoken

enc = tiktoken.get_encoding("o200k_base")
def tokens(obj):
    text=obj if isinstance(obj,str) else json.dumps(obj,ensure_ascii=False,separators=(',',':'))
    return len(enc.encode_ordinary(text))

manifest = json.loads(Path('tasks.json').read_text())
cases = {(repo,t['file']):t for repo,s in manifest.items() for t in s['tasks']}
events = list(map(json.loads,open(sys.argv[1] if len(sys.argv)>1 else 'raw.jsonl')))
schemas = {(e['repo'],e['arm']):tokens(e['content']) for e in events if e['kind']=='schema'}
verifications = {(e['repo'],e['arm']):e['ms'] for e in events if e['kind']=='verification'}
index = {e['repo']:e['ms'] for e in events if e['kind']=='index'}
rows = []
for r in events:
    if r['kind']!='repair':continue
    repo,arm,issue = r['repo'],r['arm'],r['issue']
    case = cases[repo,issue['file']]
    assert all(case[k]==issue[k] for k in ['name','file','line','column','typo'])
    assert issue['diagnostic'] in r['before'] and issue['diagnostic']['code'] in (2304,2552)
    correct = r['restoredHash']==case['originalHash'] and not r['after']
    assert bool(correct) == r['pass']
    detail = []
    for c in r['calls']:
        request = {'tool':c['name'],'args':c['args']}
        detail.append({**request,'requestTokens':tokens(request),'responseTokens':tokens(c['text']),
                       'responseSha256':hashlib.sha256(c['text'].encode()).hexdigest()})
    result = sum(c['responseTokens'] for c in detail)
    inputs = tokens(issue)+result+tokens({'errors':r['after']})
    outputs = sum(c['requestTokens'] for c in detail)+tokens({'edit':r.get('patch')})
    schema = schemas[repo,arm]
    rows.append(dict(repo=repo,arm=arm,issue=issue,calls=detail,edit=r.get('patch'),before=r['before'],after=r['after'],
                     verified=correct,actualHash=r['restoredHash'],results=result,inputs=inputs,outputs=outputs,
                     dynamic=inputs+outputs,schema=schema,cold=schema+inputs+outputs,lookupAndSolveMs=round(r['lookupAndSolveMs'],3)))
totals=[]
for arm in ['explore','node','node-hinted','focus','at','read']:
    selection=[r for r in rows if r['arm']==arm]
    assert len(selection)==len(cases) and {(r['repo'],r['issue']['file']) for r in selection}==set(cases)
    verified=sum(r['verified'] for r in selection)
    counts={k:sum(r[k] for r in selection) for k in ['results','inputs','outputs','dynamic','schema','cold']}
    totals.append(dict(arm=arm,tasks=len(selection),verified=verified,firstLookup=sum(r['verified'] and len(r['calls'])==1 for r in selection),
               followupReads=sum(len(r['calls'])-1 for r in selection),**counts,
               resultPerVerified=round(counts['results']/verified,2) if verified else None,
               dynamicPerVerified=round(counts['dynamic']/verified,2) if verified else None,
               coldPerVerified=round(counts['cold']/verified,2) if verified else None,
               lookupAndSolveMs=round(sum(r['lookupAndSolveMs'] for r in selection),2),
               applyAndVerifyMs=round(sum(verifications[k,arm] for k in manifest),2)))
    print(totals[-1])
print('index ms',index)
print('diagnostics',collections.Counter(r['issue']['diagnostic']['code'] for r in rows if r['arm']=='read'))
print('failures',[(r['arm'],r['issue']['name']) for r in rows if not r['verified']])
Path('results.json').write_text(json.dumps(dict(summary=totals,indexMs=index,rows=rows),indent=2)+'\n')
