"""Decompose the serial latency profile into adjacent intervals in milliseconds."""
import json, math, statistics as st
from pathlib import Path
root=Path(__file__).resolve().parent
cfg=json.loads((root/'config.json').read_text())
rows=[json.loads(s) for s in (root/'samples.jsonl').read_text().splitlines()]
ops=cfg.get('specs',cfg.get('rows'))
n=100 if 'specs' in cfg else 60
assert len(rows)==n*len(ops)
# One serial request per read, no other clients. Connect by sequence and
# validate the first server send against the client stream's write-to-data interval.
calls=[]
current=None
for line in (root/'server.txt').read_text().splitlines():
    ts,thread,op=line.split()
    ts=round(float(ts)*1e6)
    if op=='Req':
        assert current is None
        current={'thread':thread,'start':ts}
    elif current is not None:
        assert current['thread']==thread
        if op=='Sen':
            current.setdefault('send',ts)
        else:
            assert op=='Res' and 'send' in current
            calls.append(((current['send']-current['start'])/1000,(ts-current['start'])/1000))
            current=None
assert current is None and len(calls)>=len(rows)+8
for row,(first,full) in zip(rows,calls[-len(rows):]):
    t=dict(zip(cfg['boundaries'],row['msFromStart']))
    assert 0<=first<=full and first<=t['firstData']-t['write']+1
    row.update(handlerToSendMs=first,handlerTotalMs=full)
def summary(items):
    xs=sorted(items)
    return {key:round(v,5) for key,v in [('median',st.median(xs)),('p95',xs[math.ceil(.95*len(xs))-1]),('max',xs[-1]),('mean',st.mean(xs))]}
out={'config':cfg}
bs=cfg['boundaries']
ranges=list(zip(bs,bs[1:]))+[('sdk','write'),('write','firstData'),('firstData','finish'),('finish','sdkReturn'),('sdk','sdkReturn'),('start','apiReturn')]
for op in ops:
    r=[item for item in rows if item['op']==op]
    assert sorted(x['i'] for x in r)==list(range(n))
    timings=[dict(zip(bs,x['msFromStart'])) for x in r]
    slow=sorted(timings,key=lambda x:-x['apiReturn'])[:3]
    g=out[op]={'n':len(r),'messages':summary(x['results'] for x in r),'intervals':{}}
    for field in ['handlerToSendMs','handlerTotalMs','clientCpuMs','activeMs','idleMs','maxTickMs']:
        g[field]=summary(x[field] for x in r)
    print(op,g['handlerToSendMs'],g['maxTickMs'])
    for a,b in ranges:
        label=a+'-'+b
        d=g['intervals'][label]=summary(x[b]-x[a] for x in timings)
        d['fractionOfSum']=round(sum(x[b]-x[a] for x in timings)/sum(x['apiReturn'] for x in timings),5)
        d['fractionOfSlowest5pct']=round(sum(x[b]-x[a] for x in slow)/sum(x['apiReturn'] for x in slow),5)
        print(label,d['median'],d['p95'],d['max'],d['fractionOfSum'],d['fractionOfSlowest5pct'])
(root/'summary.json').write_text(json.dumps(out,indent=2)+'\n')
