"""Replay physical package swaps, optionally comparing SpannerCG. Run from its built checkout."""
import argparse, base64, hashlib, io, json, re, shutil, subprocess, tarfile, tempfile
from pathlib import Path
from urllib.request import urlopen

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--cli', action='store_true', help='also verify the SpannerCG overlay')
parser.add_argument('--package', help='run one candidate package, e.g. zod')
parser.add_argument('--version', help='run one candidate version, e.g. 3.23.5')
args = parser.parse_args()
manifest = json.loads(Path(__file__).with_name('consumer-results.json').read_text())
tsc = ['node', 'node_modules/typescript/bin/tsc']
if subprocess.check_output(tsc + ['-v'], text=True).strip() != 'Version ' + manifest['typescript']:
    raise SystemExit('Use TypeScript ' + manifest['typescript'])

def unpack(url, path, checksum, commit=None):
    with urlopen(url, timeout=60) as response:
        data = response.read()
    digest = hashlib.sha256(data).hexdigest() if commit else base64.b64encode(hashlib.sha512(data).digest()).decode()
    if digest != checksum:
        raise ValueError('Archive checksum mismatch for ' + url)
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        if commit and archive.pax_headers.get('comment') != commit:
            raise ValueError('Unexpected consumer commit')
        for item in archive:
            if item.isfile():
                out = path.joinpath(*Path(item.name).parts[1:])
                if not out.resolve().is_relative_to(path.resolve()):
                    raise ValueError('Invalid archive path')
                out.parent.mkdir(exist_ok=True, parents=True)
                out.write_bytes(archive.extractfile(item).read())

def npm(name, version, path, digest):
    url = f'https://registry.npmjs.org/{name}/-/{name.split("/")[-1]}-{version}.tgz'
    unpack(url, path, digest)

def compile_check(root, expected):
    result = subprocess.run(tsc + ['--noEmit', '--pretty', 'false', '-p', root], capture_output=True, text=True)
    if result.returncode != (2 if expected else 0) or len(re.findall(r'error TS\d+:', result.stdout)) != expected:
        raise RuntimeError(result.stdout + result.stderr)

def repair(root, name):
    filename, old, new = {
        'lru-cache': ('src/index.ts', "import LRUCache from 'lru-cache'", "import { LRUCache } from 'lru-cache'"),
        'zod': ('src/parsers/enum.ts', 'enum: def.values,', 'enum: Array.from(def.values),')
    }[name]
    src = root / filename
    text = src.read_text()
    if text.count(old) != 1:
        raise ValueError('Unexpected repair context')
    src.write_text(text.replace(old, new))

for case in manifest['cases']:
    name = case['package']
    runs = [r for r in case['runs'] if not args.version or r['version'] == args.version]
    if not runs or (args.package and args.package != name):
        continue
    with tempfile.TemporaryDirectory() as temp:
        consumer = Path(temp) / 'consumer'
        unpack(case['url'], consumer, case['archive_sha256'], case['commit'])
        lock = json.loads((consumer / 'package-lock.json').read_text())['packages']
        for dep in case['dependencies']:
            key = 'node_modules/' + dep
            entry = lock[key]
            npm(dep, entry['version'], consumer / key, entry['integrity'].removeprefix('sha512-'))
        compile_check(consumer, case['baseline_errors'])
        for i, run in enumerate(runs):
            candidate, project = Path(temp) / f'pkg{i}', Path(temp) / f'project{i}'
            npm(name, run['version'], candidate, run['sha512'])
            shutil.copytree(consumer, project)
            if run['fix']:
                repair(project, name)
            if args.cli and run['expected']:
                result = subprocess.run(['node', 'dist/bin/codegraph.js', 'verify-change', candidate,
                                         project, '--json'], capture_output=True, text=True)
                check = json.loads(result.stdout)['consumers'][0]
                expected = run['expected']
                count = case['baseline_errors'] or run['errors']
                if (check['status'] != expected or len(check['diagnostics']) != count
                        or result.returncode != {'clean': 0, 'regression': 1, 'unknown': 2}[expected]):
                    raise RuntimeError(result.stdout + result.stderr)
            target = project / 'node_modules' / name
            shutil.rmtree(target)
            shutil.copytree(candidate, target)
            compile_check(project, run['errors'])
            print(case['consumer'], name, run['version'], 'repair' if run['fix'] else 'original',
                  'tsc errors', run['errors'], flush=True)
