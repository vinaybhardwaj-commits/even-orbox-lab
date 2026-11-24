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
    m = json.load(open(p[:-4] + '.meta.json')); w = json.load(open('%s/round2/%s/windows.json' % (NP, x['c'])))['windows'][x['idx']]
    ok = True; why = []
    d = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p], capture_output=True, text=True).stdout)
    full = m['lead_in'] == 30 and m['lead_out'] == 30
    if not (90 <= d <= 120 or (not full and 60 <= d < 90)): ok = False; why.append('duration %.1f' % d)
    if abs(d - (m['lead_in'] + m['target'] + m['lead_out'])) > 2: ok = False; why.append('duration vs meta %.1f' % d)
    if not (55 <= m['target'] <= 65): ok = False; why.append('target %s' % m['target'])
    ds = []; ctl = []
    for k in (10, 30, 50):
        ts = min(w['ts'], key=lambda t: abs(t - (w['t_from'] + k)))
        still = Image.open(w['frames'][w['ts'].index(ts)]).convert('L').resize((64, 36))
        ct = m['lead_in'] + (ts - w['t_from'])
        ds.append(diff(grab(p, ct + 0.2), still))
        other = ts + 40 if ts + 40 < w['t_from'] + 60 else ts - 40
        ctl.append(diff(grab(p, m['lead_in'] + (other - w['t_from']) + 0.2), still))
    if max(ds) > 14 or max(ds) >= min(ctl): ok = False; why.append('frames differ %s vs control %s' % ([round(v, 1) for v in ds], [round(v, 1) for v in ctl]))
    print(x['id'], 'OK' if ok else 'FAIL', 'dur %.1f lead %d/%d size %.1fMB diff %s ctl %s %s' % (d, m['lead_in'], m['lead_out'], os.path.getsize(p) / 1e6, [round(v, 1) for v in ds], [round(v, 1) for v in ctl], ' '.join(why)))
    bad += not ok
print('FAILS', bad); sys.exit(1 if bad else 0)
