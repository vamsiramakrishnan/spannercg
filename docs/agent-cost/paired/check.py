from pathlib import Path
import shutil, tempfile, time, sys, json, subprocess, hashlib, tiktoken
src, engine, probe = [Path(x).resolve() for x in sys.argv[1:]]
enc=tiktoken.get_encoding('o200k_base')
def tokens(s):
    return len(enc.encode_ordinary(s))
summaries=[]
for arm in ['A','B','C']:
    packet=Path(arm+'.txt').read_text()
    response=Path(arm+'.json').read_text().strip()
    edits=json.loads(response)
    output={'arm':arm,'input':tokens(packet),'prompt':tokens(Path('prompt.txt').read_text().strip().replace('A.txt',arm+'.txt')),
            'evidenceSha256':hashlib.sha256(packet.encode()).hexdigest(),'output':tokens(response),'checks':[]}
    for case,name,file,version in [('case0','lru-cache','src/index.ts','9.1.1'),('case3','zod','src/parsers/enum.ts','3.23.5')]:
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/'app'
            shutil.copytree(src/case/'consumer',root)
            installed=root/'node_modules'/name
            shutil.rmtree(installed)
            shutil.copytree(src/case/version,installed)
            record={'case':case,'package':name,'version':version}
            for phase in ['before','after']:
                if phase=='after':
                    for edit in edits:
                        if edit['case']!=case:continue
                        assert edit['path']==file
                        contents=(root/file).read_text().split('\n')
                        i=edit['line']-1
                        assert i>=0 and contents[i]==edit['old']
                        contents[i]=edit['new']
                        (root/file).write_text('\n'.join(contents))
                start=time.monotonic()
                tsc=subprocess.run(['node',engine/'node_modules/typescript/bin/tsc','--noEmit','--pretty','false','-p','.'],cwd=root,text=True,capture_output=True)
                runtime=subprocess.run(['node',probe,engine,name,phase],cwd=root,text=True,capture_output=True)
                record[phase]={'tsc':tsc.returncode,'diagnostics':tsc.stdout.replace(str(root),'<consumer>').splitlines(),'expected_behavior_matched':runtime.returncode==0,
                          'validation_seconds':round(time.monotonic()-start,3)}
                assert (tsc.returncode==0)==(phase=='after') and runtime.returncode==0, (tsc.stdout,runtime.stderr)
            output['checks'].append(record)
    output['verified']=len(output['checks'])
    summaries.append(output)
    print({k:v for k,v in output.items() if k!='checks'},flush=True)
Path('results.json').write_text(json.dumps(summaries,indent=2))
