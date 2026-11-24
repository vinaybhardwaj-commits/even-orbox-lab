#!/usr/bin/env python3
"""Check clips: duration 90-120 s (shorter only at part end), meta offsets, and 3 frames inside the marked minute against the 1-per-second stills.
Usage: check-clips.py [id ...]  (default: every clip that exists). Prints one line per clip and a summary; exit 1 on any fail."""
import json, os, subprocess, sys, io
from PIL import Image, ImageChops
NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot'); S2 = NP + '/surgeon2'
plan = json.load(open(S2 + '/plan.json')); want = sys.argv[1:] or [x['id'] for x in plan]
def grab(path, t):
    r = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-ss', '%.3f' % t, '-i', path, '-frames:v', '1', '-vf', 'scale=640:-2', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'], capture_output=True)
    return Image.open(io.BytesIO(r.stdout)).convert('L').resize((64, 36))
def diff(a, b): return sum(ImageChops.difference(a, b).getdata()) / (64 * 36)
bad = 0
for x in plan:
    if x['id'] not in want: continue
    p = '%s/clips/%s.mp4' % (S2, x['id'])
    if not os.path.exists(p): print(x['id'], 'MISSING'); bad += 1; continue
    m = json.load(open(p[:-4] + '.meta.json')); w = json.load(open('%s/round2/%s/windows.json' % (NP, x['c'])))['windows'][int(x['id'].split('-w')[1])]
    ok = True; why = []
    d = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p], capture_output=True, text=True).stdout)
    full = m['lead_in'] == 30 and m['lead_out'] == 30
    if not (90 <= d <= 120 or (not full and 60 <= d < 90)): ok = False; why.append('duration %.1f' % d)
    if abs(d - (m['lead_in'] + m['target'] + m['lead_out'])) > 2: ok = False; why.append('duration vs meta %.1f' % d)
    if not (55 <= m['target'] <= 65): ok = False; why.append('target %s' % m['target'])
    ds = []; ctl = []; best = []
    for k in (10, 30, 50):
        ts = min(w['ts'], key=lambda t: abs(t - (w['t_from'] + k)))
        still = Image.open(w['frames'][w['ts'].index(ts)]).convert('L').resize((64, 36))
        ct = m['lead_in'] + (ts - w['t_from'])
        sc = {o: diff(grab(p, ct + o + 0.2), still) for o in range(-4, 5)}
        bo = min(sc, key=sc.get); best.append(bo); ds.append(sc[0]); ctl.append(min(v for o, v in sc.items() if abs(o) >= 3))
        if sc[bo] > 45: ok = False; why.append('frame %ds best offset %+d diff %.1f' % (k, bo, sc[bo]))
    if sum(abs(b) <= 1 for b in best) < 2: ok = False; why.append('fewer than 2 of 3 frames within 1 s: %s' % best)
    if sorted(best)[1] not in (-1, 0, 1): ok = False; why.append('median offset %+d' % sorted(best)[1])
    print(x['id'], 'OK' if ok else 'FAIL', 'dur %.1f lead %d/%d size %.1fMB diff@0 %s best-offsets %s %s' % (d, m['lead_in'], m['lead_out'], os.path.getsize(p) / 1e6, [round(v, 1) for v in ds], best, ' '.join(why)))
    bad += not ok
print('FAILS', bad); sys.exit(1 if bad else 0)
