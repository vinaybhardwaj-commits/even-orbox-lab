#!/usr/bin/env python3
"""Repair pass: for ledger files with missing stills, retry each missing time at offsets +3,-3,+6,-6,+10,-10 s (the sync sample at the
missing time was a P-frame; a neighbour decodes). Updates work/dense_files/<id>.json in place. Run from the work folder."""
import json, os, sys, glob, time
sys.path.insert(0, os.getcwd() + '/scripts')
import dense, mp4fast, inbody
from concurrent.futures import ThreadPoolExecutor
inv = {f['id']: f for c in json.load(open('out/inventory.json'))['cases'] for f in c['files']}
def fix(p):
    r = json.load(open(p))
    if r['method'] != 'fast' or not r.get('missing_t'): return 0
    f = inv[r['id']]; dense.acquire()
    try:
        I = None
        for att in range(3):
            try: I = mp4fast.open_index(f['path']); break
            except Exception: time.sleep(10)
        if I is None: return 0
        still = list(r['missing_t']); got = 0
        for off in (3, -3, 6, -6, 10, -10):
            if not still: break
            ts = [max(1, min(int(I.duration_s) - 2, t + off)) for t in still]
            try: res = mp4fast.frames(I, ts)
            except Exception: continue
            nxt = []
            for t0, (t, j, e) in zip(still, res):
                if j is None: nxt.append(t0); continue
                fp = '%s/%s/%s_%05d.jpg' % (dense.ST, r['case'], r['id'][:10], t); open(fp, 'wb').write(j)
                ft = inbody.feats(fp)
                r['stills'].append({'case': r['case'], 'file': r['id'], 't_s': t, 'in_body': bool(inbody.in_body(ft)) if ft else None,
                                    'feats': {k: round(v, 3) for k, v in ft.items()} if ft else None, 'jpg': os.path.relpath(fp, dense.ST), 'shifted_from': t0})
                got += 1
            still = nxt
        r['missing_t'] = still; r['stills'].sort(key=lambda s: s['t_s'])
        open(p + '.tmp', 'w').write(json.dumps(r)); os.replace(p + '.tmp', p); return got
    finally: dense.release()
ps = glob.glob('work/dense_files/*.json')
with ThreadPoolExecutor(14) as ex: res = list(ex.map(fix, ps))
print('recovered stills', sum(res))
