"""Audit raw per-transition records. Times in milliseconds, sizes in stored base64 bytes."""
from collections import defaultdict, Counter
from pathlib import Path
import hashlib, json, math, statistics, sys

if not __debug__: raise RuntimeError("Run without -O")
recorded = len(sys.argv) == 1
base = Path(__file__).resolve().parent / "evidence" if recorded else Path(sys.argv[1])
read = lambda p: json.loads(p.read_bytes())
median = statistics.median
def dist(xs):
    x = sorted(xs)
    return dict(n=len(x), median=median(x), p95=x[math.ceil(.95*len(x))-1], p99=x[math.ceil(.99*len(x))-1])

def summary(samples):
    records = [r["update"] for r in samples]
    reps = sorted(set(r["rep"] for r in samples))
    def total(fn):
        return median(sum(fn(r["update"]) for r in samples if r["rep"] == rep) for rep in reps)
    item = dict(n=len(samples),index=total(lambda s:s["index"]),push=total(lambda s:s["push"]),
      cpu=total(lambda s:s["cpuMs"]),ingest=total(lambda s:s["index"]+s["push"]),
      first=total(lambda s:s["at"]["1"]),q100=total(lambda s:s["at"]["100"]),
      cold=dist(s["coldFirst"] for s in records),warm=dist(x for s in records for x in s["warm"]),
      sweep=dist(x for s in records for x in s["first"]),later=dist(x for s in records for x in s["first"][1:]),
      trials=[sum(r["update"]["at"]["1"] for r in samples if r["rep"]==rep) for rep in reps])
    if "segments" in records[0]:
        for key in ["active","activeBytes","added","addedBytes","manifestBytes","retainedBytes"]:
            item[key]=total(lambda s:s["segments"][key])
        item.update(read=total(lambda s:s["cold"]["bytes"]),payloads=total(lambda s:s["cold"]["payloads"]),
                    next=dist(s["retained"]["at"]["1"] for s in records))
        if "session" in records[0]:
            item.update(session=dist(s["session"]["at"]["1"] for s in records),
                        cached=total(lambda s:s["session"]["owners"]["1"].get("cached",0)),
                        stage=total(lambda s:s["writer"]["stageMs"]))
    return item

def observations(folder):
    if recorded:
        for i,line in enumerate((folder/"updates.jsonl").read_text().splitlines()):
            yield i,json.loads(line)
    else:
        for f in folder.glob("*.json"):
            if f.stem.isdigit(): yield int(f.stem),read(f)

def audit(experiment):
    folder = base/experiment
    oracle = read(base.parent.parent/"track7/oracle.json" if recorded else
                  base/("oracle-held.json" if experiment=="held" else "oracle.json"))
    dirs = sorted(folder.glob("round-*")) or [folder]
    byarm = defaultdict(list)
    groups = set()
    counts = Counter()
    for d in dirs:
        status = read(d/"after.json")
        assert status["neighbors"]==read(d/"neighbors.json")
        targets = status["targets"]
        assert status["scopes"]==50000==status["neighbors"]["repos"]["n"]+len(targets)
        log = (d/("checks.txt" if recorded else "replay.log")).read_text().splitlines()
        assert "Populated scopes 50000" in log
        updates = [l for l in log if l.startswith("update ") and l.endswith(" verified")]
        assert len(updates)==len(targets)
        comparisons=[l for l in log if l.startswith("complete adjacency ") and l.endswith(" strictly equal")]
        counts["adjacency"]+=sum(int(l.split()[4]) for l in comparisons)
        checks=0
        for slot,r in observations(d):
            arm=r.get("mode") or {"rows":"rows","segments":"v1","demand":"functions"}[r["arm"]]
            idx,name,rep=r["i"],r["name"],r["rep"]
            case=oracle[name]
            assert slot==idx and rep==idx//9
            if experiment=="final":
                tip=idx//3%3
                assert name==list(oracle)[tip]
                assert arm==["rows","v1","direct+256+digest+cache"][(idx+rep+tip)%3]
            head=targets[idx%len(targets)]
            assert r["repo"]==head["repo_id"] and not head["active_job_id"] and head["writer_epoch"]==3
            assert case["to"]==head["head_sha"]==r["to"] and case["from"]==r["from"]
            assert (arm,rep,name) not in groups
            groups.add((arm,rep,name))
            s=r["update"]
            assert r["parent"]["summary"]==case["before"]["summary"] and s["summary"]==case["after"]["summary"]
            assert len(s["first"])==len(s["warm"])==len(set(case["probes"]))==100
            assert 0 < s["index"]+s["push"] < s["at"]["1"] < s["at"]["100"]
            assert abs(s["at"]["1"]-s["index"]-s["push"]-s["coldFirst"])<1e-6
            if r["arm"]!="rows":
                checks+=2
                assert head["segment_root"]==s["segments"]["root"]
                assert s["segments"]["added"]==s["tables"]["pool_graph_segments.insertOrUpdate"]
                assert s["cold"]["batches"]==2 and s["owners"]["1"]["loaded"]==s["sharing"]["owners"]
                if "cache" in arm:
                    assert s["session"]["owners"]["1"]["cached"]>0
                    if experiment in ("final","held"): assert not s["owners"]["1"]["cached"]
            if name=="fa38120" and r["arm"]=="demand":
                assert s["bindings"]["checks"]==144 and s["bindings"]["skippedCalls"]==14249
                assert s["writer"]["compilerCalls"]+s["bindings"]["skippedCalls"]==14393
                if "direct" in arm: assert s["retainedMisses"]==14107
            counts["updates"]+=1
            byarm[arm].append(r)
        assert len(comparisons)==checks
    expected=3 if experiment in ("reference","final") else 1
    assert len(byarm)==3 and len(groups)==expected*9
    assert groups=={(a,i,n) for a in byarm for i in range(expected) for n in oracle}
    return {"checks":dict(counts), **{name:{a:summary([r for r in rs if name=="all" or r["name"]==name])
      for a,rs in sorted(byarm.items())} for name in ["all",*oracle]}}

def binding_audit():
    root=base/"bindings"
    info=read(root/"results.json")
    def rows(name,key):
        data=(root/(name+".jsonl")).read_bytes().splitlines()
        assert hashlib.sha256(b"\n".join(data)).hexdigest()==info[key]["digest"]
        return Counter(tuple(json.loads(row)) for row in data)
    parent,update=rows("warm-before","warmBefore"),rows("warm-after","warmAfter")
    assert parent==rows("clean-before","cleanBefore")==rows("isolated-before","warmBefore")
    assert update==rows("isolated-after","warmAfter")
    changed={r[0] for r in update}
    full=update+Counter({r:n for r,n in parent.items() if r[0] not in changed})
    assert full==rows("clean-after","cleanAfter")
    return {"parent":parent.total(),"tip":full.total(),"misses":sum(n for r,n in full.items() if r[6] is None)}

names = ["final"] if recorded else sys.argv[2:] or ["reference","sizes","storage","cpu","local","final","held"]
result={name:audit(name) for name in names}
if len(sys.argv)==2: result["bindings"]=binding_audit()
print(json.dumps(result,sort_keys=True,indent=2))
