import json, sys,statistics
rows = [json.loads(row) for fn in sys.argv[1:] for row in open(fn)]
print('Key\tfiles\ttests\tdependents\toldCalls\tnewCalls\tbeforeMS\tafterMS\twallGain\tbeforeCPU\tafterCPU\tcpuGain')
for r in rows:
 c=r.get('cpuMs')
 b,a=(statistics.median(c[k]) for k in ['previous','affectedTests']) if c else (0,0)
 print(r['key'],r['files'],r['tests'],r['dependents'],r['calls']['previous'],r['calls']['affectedTests'],round(r['before'],3),round(r['after'],3),round(r['speedup'],2),round(b,3),round(a,3),round(b/a,2) if a else 'x',sep='\t')
print('Total files',sum(r['files'] for r in rows),'Total calls', sum(r['calls']['previous'] for r in rows),'->', sum(r['calls']['affectedTests'] for r in rows),'Total tests',sum(r['tests'] for r in rows))
