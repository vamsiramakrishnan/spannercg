"""Generate the isolated offline fixture tree from checksummed public archives."""
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile

manifest = json.loads(Path('consumer-results.json').read_text())
archives = Path(sys.argv[1])
root = Path('work')
root.mkdir()
urls = {}

def unpack(url, dest, digest, commit=None):
    key = hashlib.sha256(url.encode()).hexdigest()
    urls[key] = url
    data = (archives/key).read_bytes()
    actual = hashlib.sha256(data).hexdigest() if commit else base64.b64encode(hashlib.sha512(data).digest()).decode()
    assert digest == actual, url
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        if commit:
            assert archive.pax_headers.get('comment') == commit
        for item in archive:
            if not item.isfile():
                continue
            out = dest.joinpath(*Path(item.name).parts[1:])
            assert out.resolve().is_relative_to(dest.resolve())
            out.parent.mkdir(exist_ok=True, parents=True)
            out.write_bytes(archive.extractfile(item).read())

def npm(name, version, dest, digest):
    url = f'https://registry.npmjs.org/{name}/-/{name.split("/")[-1]}-{version}.tgz'
    unpack(url, dest, digest)

def repair(folder, package):
    filename, old, new = {
        'lru-cache': ('src/index.ts', "import LRUCache from 'lru-cache'", "import { LRUCache } from 'lru-cache'"),
        'zod': ('src/parsers/enum.ts', 'enum: def.values,', 'enum: Array.from(def.values),')
    }[package]
    src = folder / filename
    text = src.read_text()
    assert text.count(old) == 1
    src.write_text(text.replace(old, new))

batches = []
for i,case in enumerate(manifest['cases']):
    pkg = case['package']
    for fixed in [False, True]:
        runs = [r for r in case['runs'] if r['fix'] == fixed]
        if not runs:
            continue
        folder = root / ('case'+str(i)+('-fixed' if fixed else ''))
        consumer = folder/'consumer'
        unpack(case['url'], consumer, case['archive_sha256'], case['commit'])
        lock = json.loads((consumer / 'package-lock.json').read_text())['packages']
        for dep in case['dependencies']:
            key = 'node_modules/' + dep
            e = lock[key]
            npm(dep, e['version'], consumer/key, e['integrity'].removeprefix('sha512-'))
        if fixed:
            repair(consumer, pkg)
        elif i == 3:
            e = lock['node_modules/'+pkg]
            runs = [dict(version=case['installed'], sha512=e['integrity'].removeprefix('sha512-'),
                         fix=False, errors=0, expected='clean')] + runs
        for run in runs:
            npm(pkg,run['version'],folder/run['version'],run['sha512'])
        batches.append(dict(folder=str(folder), package=pkg, installed=case['installed'], consumer=case['consumer'],
                            fixed=fixed, runs=runs))
(root/'batches.json').write_text(json.dumps(batches,indent=2))
Path('archive-map.json').write_text(json.dumps(urls,indent=2))
print(len(batches),'batches',sum(len(b['runs']) for b in batches),'upgrades',len(urls),'public archives')
