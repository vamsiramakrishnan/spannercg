"""Physical package swaps checked by independent tsc CLI in separate disposable copies."""
from pathlib import Path
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time

tsc = ['node',str(Path(sys.argv[1]).resolve() / 'node_modules/typescript/bin/tsc')]
assert subprocess.check_output([*tsc,'-v'],text=True).strip() == 'Version 5.9.3'
batches = json.loads(Path('work/batches.json').read_text())

def compile_project(project):
    t = time.perf_counter()
    r = subprocess.run([*tsc,'--noEmit','--pretty','false','-p','.'],cwd=project,capture_output=True,text=True)
    ms = round((time.perf_counter()-t)*1000,2)
    text = r.stdout.replace(str(project.resolve())+'/','').rstrip()
    diagnostics = []
    for line in text.splitlines():
        match = re.match(r'^(.+?)\((\d+),(\d+)\): error TS(\d+): (.*)$', line)
        if match:
            file, row, col, code, message = match.groups()
            diagnostics.append(dict(file=file,line=int(row),column=int(col),code=int(code),message=message))
        else:
            assert line.startswith(' ') and diagnostics, line
            diagnostics[-1]['message'] += '\n'+line
    assert r.returncode == (2 if diagnostics else 0) and not r.stderr,(r.returncode,r.stderr)
    return dict(tsc_ms=ms,diagnostics=diagnostics)

rows = []
for batch in batches:
    folder = Path(batch['folder'])
    with tempfile.TemporaryDirectory(dir='work') as temp:
        project = Path(temp)/'consumer'
        shutil.copytree(folder/'consumer',project)
        before = compile_project(project)
        for run in batch['runs']:
            target = project/'node_modules'/batch['package']
            shutil.rmtree(target)
            shutil.copytree(folder/run['version'],target)
            after = compile_project(project)
            assert len(after['diagnostics'])==run['errors'], (run,after)
            status = 'unknown' if before['diagnostics'] else 'regression' if after['diagnostics'] else 'clean'
            assert run['expected'] in (status,None)
            print(batch['folder'],run['version'],status,len(before['diagnostics']),len(after['diagnostics']),flush=True)
            rows.append(dict(folder=batch['folder'],version=run['version'],before=before,after=after,status=status))
            Path('oracle.json').write_text(json.dumps(rows,indent=2))
