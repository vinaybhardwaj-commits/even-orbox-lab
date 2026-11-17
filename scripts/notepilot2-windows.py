#!/usr/bin/env python3
"""Round 2: list the 60 s windows of the in-body stretches of one case from the frames on disk (frames read only).
Frame name p<part>_s<seg>_<sec>.jpg. A window = 60 s of one stretch segment from its first frame; 12 frames at +0,5,...,55 s (those that exist).
Windows with fewer than 4 frames are dropped and counted. Writes round2/<case>/windows.json. Usage: python3 -I notepilot2-windows.py <case>"""
import glob, json, os, re, sys, collections
NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot'); case = sys.argv[1]
g = collections.defaultdict(dict)
for f in glob.glob('%s/%s/frames/*.jpg' % (NP, case)):
    m = re.match(r'p(\d+)_s(\d+)_(\d+)\.jpg', os.path.basename(f)); g[(int(m[1]), int(m[2]))][int(m[3])] = f
wins, dropped = [], 0
for (p, s), fr in sorted(g.items()):
    t0, t1 = min(fr), max(fr)
    for a in range(t0, t1 + 1, 60):
        ts = [t for t in range(a, a + 60, 5) if t in fr]
        if len(ts) < 4: dropped += 1; continue
        wins.append({'idx': len(wins), 'part': p, 'seg': s, 't_from': a, 't_to': min(a + 60, t1 + 1), 'frames': [fr[t] for t in ts], 'ts': ts})
os.makedirs('%s/round2/%s' % (NP, case), exist_ok=True)
json.dump({'case': case, 'dropped_short': dropped, 'windows': wins}, open('%s/round2/%s/windows.json' % (NP, case), 'w'))
print(case, len(wins), 'windows', dropped, 'dropped')
