#!/usr/bin/env python3
"""Note pilot verify: 10 claims per case by a fixed seed (random.Random(20261117 + case number)); one 2x2 sheet of 4 frames across each claim's
window under <case>/check/. Usage: python3 -I notepilot-pick.py <case>. Reads account.json and frames only."""
import json, os, random, subprocess, sys, glob
NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot'); case = sys.argv[1]
acc = json.load(open('%s/%s/account.json' % (NP, case)))
rng = random.Random(20261117 + int(case[1:]))
pick = sorted(rng.sample(acc['claims'], 10), key=lambda c: c['claim_id'])
out = '%s/%s/check' % (NP, case); os.makedirs(out, exist_ok=True)
files = {}
for f in glob.glob('%s/%s/frames/*.jpg' % (NP, case)):
    b = os.path.basename(f)[:-4].split('_'); files[(int(b[0][1:]), int(b[2]))] = f
res = []
for c in pick:
    a, b = int(c['t_from']), int(c['t_to']); span = max(b - a, 1)
    ts = sorted({a + round(span * k / 3) for k in range(4)})
    fr = [files[(c['part'], t)] for t in ts if (c['part'], t) in files]
    if not fr: res.append({'claim_id': c['claim_id'], 'frames': 0}); continue
    sheet = '%s/%s.jpg' % (out, c['claim_id'])
    cmd = ['ffmpeg', '-v', 'error', '-y']
    for f in fr: cmd += ['-i', f]
    n = len(fr); cmd += ['-filter_complex', ''.join('[%d:v]scale=640:360[v%d];' % (i, i) for i in range(n)) + ''.join('[v%d]' % i for i in range(n)) + 'xstack=inputs=%d:layout=%s[o]' % (n, '|'.join(['0_0', 'w0_0', '0_h0', 'w0_h0'][:n])), '-map', '[o]', '-frames:v', '1', sheet]
    subprocess.run(cmd, check=True)
    res.append({'claim_id': c['claim_id'], 'part': c['part'], 't_from': c['t_from'], 't_to': c['t_to'], 'kind': c['kind'], 'text': c['text'], 'frames': n, 'sheet': sheet})
json.dump(res, open(out + '/picks.json', 'w'), indent=1)
for r in res: print(r['claim_id'], r.get('t_from'), r.get('frames'))
