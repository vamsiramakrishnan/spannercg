from pathlib import Path
import json
import shutil
import subprocess
import sys
import tempfile
import time

build = Path(sys.argv[1]).resolve()
rows=[]
for folder,name,version in [('case0','lru-cache','9.1.1'),('case3','zod','3.23.5')]:
    for state in ['before','after']:
        root = Path('work') / (folder + ('-fixed' if state=='after' else ''))
        with tempfile.TemporaryDirectory(dir='work') as tmp:
            project = Path(tmp)/'consumer'
            shutil.copytree(root/'consumer',project)
            package = project/'node_modules'/name
            shutil.rmtree(package)
            shutil.copytree(root/version,package)
            t=time.perf_counter()
            subprocess.run(['node',Path('probes.cjs').resolve(),build,name,state],cwd=project,check=True)
            ms = round((time.perf_counter()-t)*1000,2)
            rows.append(dict(folder=str(root),version=version,phase=state,expected='failed' if state=='before' else 'passed',
                             matched=True,wall_ms=ms))
            print(rows[-1])
Path('probes.json').write_text(json.dumps(rows,indent=2))
