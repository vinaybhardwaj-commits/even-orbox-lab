#!/usr/bin/env python3
"""Round 2 picture check: 10 named segments per case by seed 20261117 + case number + 1000; one 3x2 sheet of 6 frames across each segment
under round2/<case>/check/. Reads named-account.json and frames only. Usage: python3 -I notepilot2-pick.py <case>"""
import json, os, random, subprocess, sys, glob
NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot'); case = sys.argv[1]
segs = json.load(open('%s/round2/%s/named-account.json' % (NP, case)))['segments']
pick = sorted(random.Random(20261117 + int(case[1:]) + 1000).sample(segs, min(10, len(segs))), key=lambda s: s['seg_id'])
out = '%s/round2/%s/check' % (NP, case); os.makedirs(out, exist_ok=True)
files = {}
for f in glob.glob('%s/%s/frames/*.jpg' % (NP, case)):
    b = os.path.basename(f)[:-4].split('_'); files[(int(b[0][1:]), int(b[2]))] = f
res = []
for s in pick:
    a, b = s['t_from'], s['t_to'] - 1
    ts = [round(a + (b - a) * (k + 0.5) / 6) for k in range(6)]
    fr = [files[(s['part'], t)] for t in ts if (s['part'], t) in files]
    sheet = '%s/%s.jpg' % (out, s['seg_id'])
    cmd = ['ffmpeg', '-v', 'error', '-y']
    for f in fr: cmd += ['-i', f]
    n = len(fr); cmd += ['-filter_complex', ''.join('[%d:v]scale=480:270[v%d];' % (i, i) for i in range(n)) + ''.join('[v%d]' % i for i in range(n)) + 'xstack=inputs=%d:layout=%s[o]' % (n, '|'.join(['0_0', 'w0_0', 'w0+w1_0', '0_h0', 'w0_h0', 'w0+w1_h0'][:n])), '-map', '[o]', '-frames:v', '1', sheet]
    subprocess.run(cmd, check=True)
    res.append({'seg_id': s['seg_id'], 'step_id': s['step_id'], 'name': s['name'], 'part': s['part'], 't_from': s['t_from'], 't_to': s['t_to'], 'structures': s['structures'], 'instruments': s['instruments'], 'frames': n, 'sheet': sheet})
json.dump(res, open(out + '/picks.json', 'w'), indent=1)
for r in res: print(r['seg_id'], r['step_id'], r['name'], '|', ', '.join(r['structures'][:5]))
