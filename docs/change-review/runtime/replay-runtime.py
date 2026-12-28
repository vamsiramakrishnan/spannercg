"""Run the pinned Zod consumer's runtime checks with no network or write permission."""
import base64, ctypes as C, hashlib, io, json, re, shutil, statistics, subprocess, tarfile, tempfile, time
from pathlib import Path
from urllib.request import urlopen

sha = '819447de70076ad106a9a4b911adcb27c3e04ec0'
src_digest = 'ec4e5468d2e07aebeb6cb99b61f89df35dc06b80aac9b86615e4256b898a1921'
new_sri = 'sha512-fkwiq0VIQTksNNA131rDOsVJcns0pfVUjHzLrNBiF/O/Xxb5lQyEXkhZWcJ7npWsYlvs+h0jFWXXy4X46Em1JA=='
deps = 'zod fast-diff ajv ajv-formats local-ref-resolver fast-deep-equal json-schema-traverse require-from-string uri-js punycode'.split()
node = shutil.which('node')
esbuild = Path('node_modules/@esbuild/linux-x64/bin/esbuild').resolve()
env = {'TZ': 'UTC', 'LANG': 'C.UTF-8', 'GOMAXPROCS': '1'}

def stage(key, url, digest):
    folder = root / key
    archive = urlopen(url, timeout=40).read()
    actual = ('sha512-' + base64.b64encode(hashlib.sha512(archive).digest()).decode()
              if digest.startswith('sha512-') else hashlib.sha256(archive).hexdigest())
    if actual != digest:
        raise ValueError('Unexpected archive hash for ' + key)
    with tarfile.open(fileobj=io.BytesIO(archive)) as files:
        for item in files:
            if item.isfile():
                target = folder.joinpath(*Path(item.name).parts[1:])
                if not target.resolve().is_relative_to(folder.resolve()):
                    raise ValueError('Invalid archive path')
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(files.extractfile(item).read())
    return folder

def no_network():
    sec = C.CDLL('libseccomp.so.2')
    sec.seccomp_init.restype = C.c_void_p
    ctx = C.c_void_p(sec.seccomp_init(0x7fff0000))
    if not ctx.value:
        raise RuntimeError('Cannot create seccomp filter')
    for syscall in (b'socket', b'connect', b'bind', b'listen', b'accept', b'accept4', b'io_uring_setup'):
        nr = sec.seccomp_syscall_resolve_name(syscall)
        if nr < 0 or sec.seccomp_rule_add(ctx, 0x50001, nr, 0):
            raise RuntimeError('Cannot prepare seccomp filter')
    if sec.seccomp_load(ctx):
        raise RuntimeError('Cannot restrict sockets')

def run(folder, entry, coverage=False):
    cmd = [node, '--permission', '--allow-fs-read=' + str(folder), '--max-old-space-size=384']
    if coverage:
        cmd += ['--allow-inspector', '-e', Path(__file__).with_name('coverage.cjs').read_text()]
    start = time.monotonic()
    proc = subprocess.run(cmd + [entry], cwd=folder, env=env, capture_output=True, text=True,
                          preexec_fn=no_network, timeout=30, stdin=subprocess.DEVNULL)
    elapsed = round((time.monotonic() - start) * 1000, 2)
    if proc.returncode:
        raise RuntimeError(proc.stderr[:1200] + proc.stdout[:800])
    suites = re.findall(r'✔ .*: (\d+) tests? passed', proc.stdout)
    if not suites or '❌' in proc.stdout + proc.stderr:
        raise RuntimeError(proc.stdout[:500])
    if coverage:
        return {'passed': sum(map(int, suites)), 'calls': int(re.search(r'^parseEnumDef (\d+)$', proc.stdout, re.M)[1])}
    return {'passed': sum(map(int, suites)), 'suites': len(suites), 'ms': elapsed}

with tempfile.TemporaryDirectory() as d:
    root = Path(d)
    source = stage('upstream/zod-to-json-schema@' + sha,
                   'https://codeload.github.com/StefanTerdell/zod-to-json-schema/tar.gz/' + sha, src_digest)
    lock = json.loads((source / 'package-lock.json').read_text())['packages']
    baseline = root / 'baseline'
    for dep in deps:
        entry = lock['node_modules/' + dep]
        dep_dir = stage(dep + '@' + entry['version'], entry['resolved'], entry['integrity'])
        shutil.copytree(dep_dir, baseline / 'node_modules' / dep)
    candidate = stage('zod@3.23.5', 'https://registry.npmjs.org/zod/-/zod-3.23.5.tgz', new_sri)
    inputs = [str(p.relative_to(source)) for sub in ['src','test'] for p in (source / sub).rglob('*.ts')
              if p.name != 'createIndex.ts']
    build = [esbuild, '--platform=node', '--target=node24', '--format=cjs', '--log-level=error']
    subprocess.run(build + ['--outdir=' + str(baseline), *inputs], cwd=source, env=env, check=True)
    proposed, fixed = root / 'proposed', root / 'fixed'
    shutil.copytree(baseline, proposed)
    shutil.rmtree(proposed / 'node_modules/zod')
    shutil.copytree(candidate, proposed / 'node_modules/zod')
    shutil.copytree(proposed, fixed)
    repair = (source / 'src/parsers/enum.ts').read_text().replace('enum: def.values,', 'enum: Array.from(def.values),')
    js = subprocess.check_output(build + ['--loader=ts'], text=True, input=repair, env=env)
    (fixed / 'src/parsers/enum.js').write_text(js)
    entries = ['test/allParsers.test.js','test/index.js']
    results = dict(consumer='StefanTerdell/zod-to-json-schema@' + sha,
                   node=subprocess.check_output([node, '-v'], env=env, text=True).strip(),
                   esbuild=subprocess.check_output([esbuild, '--version'], env=env, text=True).strip(),
                   baseline='zod@3.23.3', proposed='zod@3.23.5', fixed='zod@3.23.5 and Array.from(def.values)',
                   runs={}, baseline_coverage={})
    projects = [baseline, proposed, fixed]
    for i in range(3):
        for project in projects[i:] + projects[:i]:
            for entry in entries:
                record = run(project, entry)
                key = project.name + '/' + entry
                current = results['runs'].setdefault(key, {'ms':[]})
                current['ms'].append(record.pop('ms'))
                current.update(record)
                current['median_ms'] = statistics.median(current['ms'])
    files = re.findall(r'import "\./(.+?\.test\.js)"', (source / 'test/index.ts').read_text())
    for f in files:
        results['baseline_coverage']['test/' + f[:-2] + 'ts'] = run(baseline, 'test/' + f, True)
    assert len(files) == 31 and sum(item['passed'] for item in results['baseline_coverage'].values()) == 187
    print(json.dumps(results, indent=2))
