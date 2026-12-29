from pathlib import Path
import sqlite3, json, re, hashlib, subprocess, sys
projects = ['hono','ky','middleware','zod']
cases=Path(sys.argv[1])
def sample(repo):
    root=cases/(repo+'-wide')
    db=sqlite3.connect((root/'.spannercg/spannercg.db').resolve().as_uri()+'?mode=ro',uri=True)
    targets=[]
    rows=db.execute("SELECT name,file_path,start_line,end_line FROM nodes WHERE kind IN ('method','function') AND end_line-start_line BETWEEN 2 AND 119 AND name IN (SELECT name FROM nodes GROUP BY name HAVING count(*)=1)")
    for name,path,start,end in rows:
        if re.search(r'(^|/)(tests?|test-d|examples?|__tests__|mocks?|fixtures?|benchmarks?)/|\.(spec|test)\.',path,re.I):continue
        if not re.fullmatch(r'#?[A-Za-z_$][\w$]{2,}',name):continue
        lines=(root/path).read_text().splitlines()
        if not (0<start<=end<=len(lines)) or name not in lines[start-1]:continue
        targets.append(dict(name=name,path=path,start=start,end=end))
    targets.sort(key=lambda x:hashlib.sha256((repo+'/'+x['name']).encode()).hexdigest())
    print(repo,len(targets),[t['name'] for t in targets[:6]])
    return dict(revision=subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip(),eligible=len(targets),targets=targets[:24])
Path('sample.json').write_text(json.dumps({r:sample(r) for r in projects},indent=2))
