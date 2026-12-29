import json,tiktoken
enc=tiktoken.get_encoding('o200k_base')
def n(s):
    return len(enc.encode_ordinary(s if isinstance(s,str) else json.dumps(s,separators=(',',':'))))
rows=json.load(open('turns.json'))
r=[{k:(x if k in ('query','repo','reused') else n(x)) for k,x in row.items()} for row in rows]
for repo in ['hono','ky','zod','all']:
 s=[a for a in r if a['repo']==repo or repo=='all']
 print(repo,[sum(a[k]+a[p] for a in s) for k,p in [('standard','args'),('labeled','list'),('response','hold')]],sum(a['reused'] for a in s))
json.dump(r,open('results.json','w'),indent=2)
