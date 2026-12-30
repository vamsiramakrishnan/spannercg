"""Recompute paired summaries from raw observations, using only the standard library."""
import json
import math
from pathlib import Path
from statistics import median
import sys

root = Path(sys.argv[1])
cases = json.loads(Path(__file__).with_name("oracle.json").read_text())
arms = ["rows", "segments", "demand"]
prefixes = ["1", "2", "5", "10", "100"]
data = {}
modes = set()
width = 9 if (root / "round-0").is_dir() else 27
for i in range(27):
    if i % width == 0:
        folder = root / f"round-{i//width}" if width == 9 else root
        after = json.loads((folder / "after.json").read_text())
        assert after["neighbors"] == json.loads((folder / "neighbors.json").read_text())
        assert len(after["targets"]) == width
        assert after["scopes"] == after["neighbors"]["repos"]["n"] + width
    record = json.loads((folder / f"{i}.json").read_text())
    if i == 0:
        functions = record.get("functions", False)
    assert record.get("functions", False) == functions
    name, arm, rep = record["name"], record["arm"], record["rep"]
    assert rep == i//9
    final = after["targets"][i%width]
    case = cases[name]
    assert record["i"] == i and record["repo"] == final["repo_id"]
    assert record["from"] == case["from"] and record["to"] == final["head_sha"] == case["to"]
    assert final["writer_epoch"] == 3 and not final["active_job_id"]
    s = record["update"]
    assert s["summary"] == case["after"]["summary"] and record["parent"]["summary"] == case["before"]["summary"]
    assert s.get("segments", {}).get("root") == final["segment_root"]
    assert len(s["first"]) == len(s["warm"]) == 100
    assert all(s["at"][a] < s["at"][b] for a,b in zip(prefixes, prefixes[1:]))
    assert len(case["probes"]) == 100 and (name, arm, rep) not in data
    if "symbolLookups" in s["writer"]:
        assert s["writer"]["symbolLookups"] <= s["writer"]["compilerCalls"]
        if (functions or arm == "demand") and name == "fa38120":
            assert s["bindings"]["checks"] == s["writer"]["symbolLookups"]
            if arm == ("segments" if functions else "demand"):
                assert s["bindings"]["inherited"] > 0
            assert record["parent"]["bindings"]["inherited"] == 0
    if arm == "demand" or (arm == "segments" and record.get("graphOnly")):
        batch = bool(record.get("graphOnly"))
        modes.add(batch)
        if batch:
            assert s["owners"]["1"]["loaded"] == s["sharing"]["owners"]
        assert s["retained"]["owners"]["1"]["reused"] == s["sharing"]["allReused"]
    data[name, arm, rep] = s
assert len(modes) == 1
assert len(data)==27
if functions:
    for i in range(3):
        for c in cases:
            rows, control, trial = (data[c,a,i] for a in arms)
            assert rows["writer"]["compilerCalls"] == control["writer"]["compilerCalls"]
            assert trial["writer"]["compilerCalls"] + trial.get("bindings",{}).get("skippedCalls",0) == control["writer"]["compilerCalls"]

def distribution(xs):
    xs = sorted(xs)
    return {"n": len(xs), "median": median(xs), "p95": xs[math.ceil(.95*len(xs))-1],
            "p99": xs[math.ceil(.99*len(xs))-1], "max": max(xs)}

def report(arm, names):
    obs = [[data[c,arm,i] for c in names] for i in range(3)]
    xs = sum(obs, [])
    def totals(fn):
        return [sum(fn(s) for s in group) for group in obs]
    def aggregate(fn):
        return median(totals(fn))
    out = {k:aggregate(lambda s:s[k]) for k in ("index","push","open","cpuMs","checked","pushed")}
    out["ingest"] = aggregate(lambda s:s["index"]+s["push"])
    out["at"] = {k:aggregate(lambda s:s["at"][k]) for k in prefixes}
    out["reps"] = {k:totals(lambda s:s["at"][k]) for k in prefixes}
    out["coldFirst"] = distribution(s["coldFirst"] for s in xs)
    for k in ("first","warm"):
        out[k] = distribution(v for s in xs for v in s[k])
    out["later"] = distribution(v for s in xs for v in s["first"][1:])
    out["laterMaxPerRun"] = distribution(max(s["first"][1:]) for s in xs)
    out["calls"] = aggregate(lambda s:s["writer"]["compilerCalls"])
    if "symbolLookups" in xs[0]["writer"]:
        for k in ("symbolLookups", "resolveMs"):
            out[k] = aggregate(lambda s:s["writer"][k])
        if arm == "demand" or functions:
            counters = ["checks","inherited","lexical","symbol"]
            if functions:
                counters += ["skippedCalls","skippedMisses","skippedBodies"]
            out["bindings"] = {k:aggregate(lambda s:s.get("bindings",{}).get(k,0))
                               for k in counters}
    out["writerSql"] = aggregate(lambda s:s["writer"]["sql"])
    out["sql"] = aggregate(lambda s:s["cold"]["sql"])
    out["blobs"] = aggregate(lambda s:s["git"]["blobs"])
    if arm!="rows":
        out["manifestBytes"] = aggregate(lambda s:s["segments"]["manifestBytes"])
        out["addedBytes"] = aggregate(lambda s:s["segments"]["addedBytes"])
        if functions:
            for k in ("added","activeBytes","retainedBytes"):
                out[k] = aggregate(lambda s:s["segments"][k])
            out["read"] = {k:aggregate(lambda s:s["cold"][k]) for k in ("batches","payloads","bytes")}
            out["parts"] = {kind:{k:aggregate(lambda s:s["segments"]["data"][kind][k])
                                  for k in ("active","added","bytes","kept","keptBytes")}
                            for kind in ("graph","sites","body")}
    if arm=="demand" or (functions and arm=="segments"):
        out["graphOnly"] = next(iter(modes))
        out["loadedByFive"] = aggregate(lambda s:s["owners"]["5"]["loaded"])
        out["loadedFirst"] = aggregate(lambda s:s["owners"]["1"]["loaded"])
        out["owners"] = aggregate(lambda s:s["sharing"]["owners"])
        out["reused"] = aggregate(lambda s:s["retained"]["owners"]["1"]["reused"])
        out["retainedFirst"] = distribution(s["retained"]["at"]["1"] for s in xs)
    return out

result = {name:{arm:report(arm,names) for arm in arms}
          for name,names in [("total",list(cases)),*((k,[k]) for k in cases)]}
for group in result.values():
    d = group["demand"]
    for key in arms[:2]:
        ref = group[key]
        group[key+"VsDemand"] = {k:ref["at"][k]/d["at"][k] for k in prefixes}
        group[key+"FasterAtP95"] = [k for k in ("coldFirst","first","warm","later","laterMaxPerRun")
                                     if ref[k]["p95"] < d[k]["p95"]]
if (root/"semantic.json").is_file():
    extra = json.loads((root/"semantic.json").read_text())
    assert len(extra)==6 and {(s["rep"],s["lazy"]) for s in extra} == {(i,v) for i in range(3) for v in [True,False]}
    assert all(s["calls"] == result["fa38120"]["demand"]["calls"] for s in extra)
    assert all(s["counts"]["1"]==0 and s["parked"]==s["calls"] for s in extra if s["lazy"])
    result["local"] = {}
    for flag in (False,True):
        samples=[s for s in extra if s["lazy"]==flag]
        result["local"][str(flag)] = {k:median(s["at"][k] for s in samples) for k in prefixes}
print(json.dumps(result,indent=2))
