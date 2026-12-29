"""Replay the same upgrades and repairs through independent or batched verify-change CLI commands."""
import argparse
import json
import os
from pathlib import Path
import resource
import subprocess
import time

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('build',type=Path,help='Built checkout root')
parser.add_argument('label')
parser.add_argument('--batch',action='store_true')
parser.add_argument('--group',action='store_true')
parser.add_argument('--reverse',action='store_true')
args = parser.parse_args()
cli = args.build.resolve()/'dist/bin/codegraph.js'
env = {**os.environ,'SPANNERCG_TELEMETRY':'0','SPANNERCG_NO_STORE_WORKER':'1','NO_COLOR':'1'}
batches = json.loads(Path('work/batches.json').read_text())
calls = []
def cpu():
    r = resource.getrusage(resource.RUSAGE_CHILDREN)
    return r.ru_utime + r.ru_stime

for batch in batches[::-1 if args.reverse else 1]:
    candidates = [r['version'] for r in batch['runs']]
    for versions in ([candidates] if args.batch else [[v] for v in candidates]):
        cmd = ['node',str(cli),'verify-change',versions[0],'consumer','--json']
        if len(versions)>1:
            cmd.extend(['--also', *versions[1:]])
        if args.group:
            cmd.append('--group-diagnostics')
        start = time.perf_counter()
        c = cpu()
        r = subprocess.run(cmd,cwd=batch['folder'],env=env,capture_output=True,text=True)
        cpu_ms = round((cpu()-c)*1000,2)
        elapsed_ms = round((time.perf_counter()-start)*1000,2)
        if r.returncode not in (0,1,2) or not r.stdout.startswith(('{','[')):
            raise RuntimeError((cmd,r.returncode,r.stdout[:250],r.stderr[:350]))
        payload = json.loads(r.stdout)
        reports = payload if isinstance(payload,list) else [payload]
        assert versions == [report['candidate']['version'] for report in reports]
        states = [report['consumers'][0]['status'] for report in reports]
        assert r.returncode==(1 if 'regression' in states else 2 if 'unknown' in states else 0)
        calls.append(dict(folder=batch['folder'],versions=versions,cpu_ms=cpu_ms,wall_ms=elapsed_ms,
                          rc=r.returncode,stdout=r.stdout))
        print(args.label,batch['folder'],versions,states,elapsed_ms,cpu_ms,flush=True)
        Path(args.label+'.json').write_text(json.dumps(calls,indent=2))
