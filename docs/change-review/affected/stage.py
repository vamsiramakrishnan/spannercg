"""Select by change scope, never by speedup. Run this under real-bench/."""
from pathlib import Path
from subprocess import check_output
import json
import re

repos = {
    'cloudspannerecosystem/spannercg': '74ada9f2c3754b084ad21ba70c4278d1cb7e2ecc',
    'honojs/hono': 'e5918fd32b515eae9fdc6660b2213e301ff51aaf',
    'colinhacks/zod': '43ef1883df72bf73116cd49c5f9e5be057a6ced1',
    'sindresorhus/ky': '1feef4d0774c3704a5bf1e36f3c9f4e10367b72a',
    'honojs/middleware': 'fdc1b7013efee590a53332f384a9042ecc3546ba'
}
def git(repo, *args):
    return check_output(['git', '-C', repo, *args]).decode().strip()
def source(path):
    return re.search(r'(^|/)(src|source)/.*\.tsx?$',path) and not re.search(r'(tests?/|\.(spec|test)\.)',path)
cases = []
out = Path("cases")
out.mkdir(exist_ok=True)
for name,tip in repos.items():
    repo = name.split('/')[1]
    if not Path(repo).exists():
        git('.', 'clone', '--no-checkout', f'https://github.com/{name}.git', repo)
        git(repo, 'checkout', '--detach',tip)
    if name.endswith('/spannercg'):
        assert git(repo,'rev-parse','HEAD')==tip
        continue
    rows = []
    commits=git(repo,'rev-list','--first-parent','--max-count=101',tip).splitlines()
    assert len(commits)==101, 'need 100 first-parent changes'
    for head,base in zip(commits,commits[1:]):
        files = git(repo,'diff','--no-renames','--name-only',base,head).splitlines()
        src = [p for p in files if source(p)]
        rows.append(dict(head=head,base=base,files=files,source=src))
    picks={'wide':max(rows,key=lambda row: len(row['source'])),
           'small':next(row for row in rows if len(row['source'])==1)}
    for size,row in picks.items():
        key = f'{repo}-{size}'
        d = out/key
        if not d.exists():
            git(repo,'worktree','add','--quiet','--detach',str(d.resolve()),row['head'])
        assert git(str(d),'rev-parse','HEAD')==row['head']
        (out/(key+'.txt')).write_text('\n'.join(row['files'])+'\n')
        subject=git(repo,'show','-s','--format=%s',row['head'])
        cases.append(dict(repo=name,tip=tip,key=key,subject=subject,**row))
        print(key, row['base'][:8], row['head'][:8],len(row['source']), len(row['files']), subject)
assert cases == json.loads(Path('cases.json').read_text()), 'unexpected Git input changes'
