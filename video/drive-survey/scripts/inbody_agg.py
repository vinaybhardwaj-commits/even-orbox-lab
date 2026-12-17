#!/usr/bin/env python3
"""Aggregate the dense sample: out/inbody/<case>.jsonl, out/inbody.tsv, contact strips out/inbody/strips/<case>.jpg.
Run from the work folder: python3 -I scripts/inbody_agg.py [--nostrips]. Reads work/dense_files/*.json and stills in work/dense/."""
import json, os, glob, re, sys, collections
from PIL import Image, ImageDraw
ROOT = os.getcwd(); OUT = ROOT + '/out'; WORK = ROOT + '/work'; ST = WORK + '/dense'
os.makedirs(OUT + '/inbody/strips', exist_ok=True)
inv = json.load(open(OUT + '/inventory.json'))['cases']
MA = {}
if os.path.exists(WORK + '/model_answers.jsonl'):
    for l in open(WORK + '/model_answers.jsonl'): x = json.loads(l); MA[x['jpg']] = x['answer']
recs = {}
for p in glob.glob(WORK + '/dense_files/*.json'):
    r = json.load(open(p)); recs[r['id']] = r
def runs(seq):
    """seq of (in_body or None, step_min). returns list of (value, minutes, count) runs; None breaks runs."""
    out = []
    for v, w in seq:
        if out and out[-1][0] == v: out[-1][1] += w; out[-1][2] += 1
        else: out.append([v, w, 1])
    return out
def agg(seq):
    """seq: ordered list of (in_body, step_min). returns dict of measures."""
    ok = [(v, w) for v, w in seq if v is not None]
    sampled = sum(w for v, w in ok); inb = sum(w for v, w in ok if v)
    rs = runs(seq); longest = max([r[1] for r in rs if r[0]] or [0])
    first = next((i for i, r in enumerate(rs) if r[0]), None); last = max([i for i, r in enumerate(rs) if r[0]] or [-1])
    gaps = [r[1] for i, r in enumerate(rs) if r[0] is False and first is not None and first < i < last]
    return dict(sampled=sampled, inbody=inb, share=(inb / sampled if sampled else 0), longest=longest, gaps=sum(1 for g in gaps if g >= 2), gap_min=sum(gaps))
rows = []; strips_made = 0
for c in inv:
    sf = [f for f in c['files'] if f['scope'] == 'surgical_candidate']
    if not sf: continue
    sf.sort(key=lambda f: (f.get('part_index') or 0, f['name']))
    seq = []; cseq = []; parts = []; lines = []; allst = []; n_ok = 0; dur_tot = 0
    for f in sf:
        r = recs.get(f['id'])
        if not r or r['method'] != 'fast' or not r['stills']:
            parts.append('%s:not sampled' % (f.get('part_index') or '?')); continue
        n_ok += 1; dur = r['duration_s']
        if c['film'] == 'open': used = [x for x in r['stills'] if x['jpg'] in MA]      # model is the test on open tapes (code test not usable there)
        else: used = r['stills']
        if not used: parts.append('%s:not sampled' % (f.get('part_index') or '?')); n_ok -= 1; dur_tot -= 0; continue
        n = len(used) + (len(r.get('missing_t') or []) if c['film'] != 'open' else 0); step = dur / n / 60.0   # minutes each still stands for
        if c['film'] == 'open': prim = [(MA[x['jpg']] == 'yes', step) for x in used]; corr = prim
        else:
            prim = [(x['in_body'], step) for x in used]
            corr = [(None if x['in_body'] is None else bool(x['in_body'] or MA.get(x['jpg']) == 'yes'), step) for x in used]
        for x, (v, _) in zip(used, prim):
            lines.append(json.dumps({'case': c['case'], 'file': f['name'], 'part': f.get('part_index'), 't_s': x['t_s'], 'in_body': v, 'test': 'model' if c['film'] == 'open' else 'code',
                                     'model_yes': (MA.get(x['jpg']) == 'yes') if x['jpg'] in MA else None, 'feats': x['feats']}))
            allst.append((f, dict(x, in_body=v)))
        seq += prim; cseq += corr; a = agg(prim)
        parts.append('%s:%.0f/%.0f' % (f.get('part_index') or '?', a['inbody'], a['sampled']))
    a = agg(seq); ac = agg(cseq)
    if lines: open('%s/inbody/%s.jsonl' % (OUT, c['case']), 'w').write('\n'.join(lines) + '\n')
    rows.append(dict(case=c['case'], parts=len(sf), parts_sampled=n_ok, still_n=len(allst), a=a, parts_txt=' '.join(parts), film=c['film'], ac=ac))
    if allst and '--nostrips' not in sys.argv:
        sp = '%s/inbody/strips/%s.jpg' % (OUT, c['case'])
        if not os.path.exists(sp):
            pick = [allst[round(i * (len(allst) - 1) / 23)] for i in range(24)] if len(allst) >= 24 else list(allst)
            W = 160; tiles = []
            for f, s in pick:
                try: im = Image.open('%s/%s' % (ST, s['jpg'])).convert('RGB')
                except Exception: im = Image.new('RGB', (320, 180))
                im = im.resize((W, max(1, round(im.height * W / im.width))))
                d = ImageDraw.Draw(im); col = (60, 200, 60) if s['in_body'] else (220, 60, 60)
                d.rectangle([0, 0, im.width - 1, im.height - 1], outline=col, width=3)
                d.text((4, 4), '%d:%02d' % (s['t_s'] // 60, s['t_s'] % 60), fill=(255, 255, 0))
                tiles.append(im)
            h = max(t.height for t in tiles); sheet = Image.new('RGB', (6 * W, 4 * h), (30, 30, 30))
            for i, t in enumerate(tiles): sheet.paste(t, ((i % 6) * W, (i // 6) * h))
            sheet.save(sp, quality=70); strips_made += 1
H = ['case', 'set', 'parts', 'parts_sampled', 'stills', 'minutes_sampled', 'inbody_minutes', 'inbody_share', 'longest_run_min', 'gaps_2min_plus', 'gap_minutes', 'test', 'corrected_inbody_minutes', 'corrected_share', 'per_part_inbody/sampled_min']
T = ['\t'.join(H)]
for r in rows:
    a = r['a']
    T.append('\t'.join(map(str, [r['case'], 'laparoscopy tower' if r['film'] == 'lap' else 'operation light (open)', r['parts'], r['parts_sampled'], r['still_n'], '%.0f' % a['sampled'], '%.0f' % a['inbody'], '%.2f' % a['share'], '%.0f' % a['longest'], a['gaps'], '%.0f' % a['gap_min'], 'model' if r['film'] == 'open' else 'code', '%.0f' % r['ac']['inbody'], '%.2f' % r['ac']['share'], r['parts_txt']])))
open(OUT + '/inbody.tsv.tmp', 'w').write('\n'.join(T) + '\n'); os.replace(OUT + '/inbody.tsv.tmp', OUT + '/inbody.tsv')
print(len(rows), 'cases;', strips_made, 'strips; sampled', sum(r['a']['sampled'] for r in rows) / 60, 'h')
