"""Nearest-rank latencies and exploratory paired moving-block confidence intervals."""
import collections
import json
import math
import pathlib
import random
import sys

path = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "hono-push.jsonl")
by_id = collections.defaultdict(dict)
for line in path.read_text().splitlines():
    row = json.loads(line)
    assert row["name"] not in by_id[row["i"]]
    by_id[row["i"]][row["name"]] = row
    assert math.isfinite(row["ms"]) and row["ms"] > 0
    assert row["edgesRestored"] == 57
    assert row["registryRows"] == row["graphRows"] == 268
    assert row["registryReads"] == row["graphReads"] == 1
n = len(by_id) - 3
assert n > 0 and sorted(by_id) == list(range(-3, n))
for i, pair in by_id.items():
    assert list(pair) == (["base", "candidate"] if i % 2 else ["candidate", "base"])
    assert pair["base"]["contentHash"] == pair["candidate"]["contentHash"]
times = [[by_id[i][arm]["ms"] for i in range(n)] for arm in ("base", "candidate")]
print(n, "pairs,", sum(a > b for a, b in zip(*times)), "candidate wins")
if n < 100:
    print("Too few pairs to estimate p99.")
    sys.exit(0)
rng = random.Random(116)
keys = [math.ceil(n*p/100)-1 for p in (50, 95, 99)]
ratios = [[], [], []]
for _ in range(10000):
    starts = [rng.randrange(n) for k in range(math.ceil(n/5))]
    sample = [(start+j) % n for start in starts for j in range(5)][:n]
    a, b = [sorted(series[i] for i in sample) for series in times]
    for key, ratios_at_key in zip(keys, ratios):
        ratios_at_key.append(a[key]/b[key])
base, candidate = map(sorted, times)
for p, k, sequence in zip((50, 95, 99), keys, ratios):
    sequence.sort()
    print(f"p{p} {base[k]:.2f} -> {candidate[k]:.2f} ms, {base[k]/candidate[k]:.2f}x "
          f"95% interval [{sequence[249]:.2f}, {sequence[9749]:.2f}]")
print(f"max {base[-1]:.2f} -> {candidate[-1]:.2f} ms")
