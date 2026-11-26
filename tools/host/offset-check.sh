#!/bin/bash
# Differential check: every Offset store (Drugs, Events, a loss total; hold or touch hold; press or Save) must equal ref/nav.ts: offset, line and body.
set -e
cd "$(dirname "$0")"
AJ=$(ls -d $HOME/.arduino15/internal/ArduinoJson_*/ArduinoJson/src | head -1)
node offset-scen.mjs > /tmp/offset-expected.txt 2>/dev/null
g++ -std=c++17 -O1 -Wno-unused-variable -Wno-unused-function -I. -I"$AJ" offset-dump.cpp -o /tmp/knob-offset-dump
/tmp/knob-offset-dump > /tmp/offset-actual.txt
python3 - <<'PY'
import json
def load(p):
    r={}
    for l in open(p).read().split("\n"):
        if not l: continue
        f=l.split("\t")
        r[f[0]]=("none",) if len(f)==2 else (f[1], f[2], json.dumps(json.loads(f[3]),sort_keys=True))
    return r
e=load("/tmp/offset-expected.txt"); a=load("/tmp/offset-actual.txt")
bad=[k for k in e if e[k]!=a.get(k)]
nstore=sum(1 for v in e.values() if v!=("none",))
print(f"offset differential: {len(e)} scenarios, {nstore} stores, {len(bad)} mismatches")
for k in bad[:5]: print("MISMATCH",k,e[k],a.get(k))
raise SystemExit(1 if bad or nstore==0 else 0)
PY
