#!/usr/bin/env python3
"""Note pilot step 1a: 1 frame per second (nearest keyframe, 0.5 s apart in this film) for the in-body stretches of one case.
Run: python3 -I notepilot-frames.py <case> [--plan-only]. Reads the survey folder read only; writes only under film/note-pilot/<case>/.
Never opens notes.json. Resumable (existing frame files are kept). Needs the Mini rclone serve on 18765 (byte-range reads only)."""
import json, os, sys, subprocess, threading
from concurrent.futures import ThreadPoolExecutor
SURVEY = os.path.expanduser('~/eta-data/orbox-staging/film/drive-survey'); sys.path.insert(0, SURVEY + '/scripts')
import mp4fast
NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot')
def _decode(annexb, codec='h264'):
    p = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', codec, '-i', 'pipe:0', '-frames:v', '1', '-vf', 'scale=640:-2', '-an',
                        '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '4', '-'], input=annexb, capture_output=True, timeout=60)
    return p.stdout if p.stdout[:3] == b'\xff\xd8\xff' else None
mp4fast._decode = _decode
assert 'min(12,' in mp4fast.MINI_RANGES
mp4fast.MINI_RANGES = mp4fast.MINI_RANGES.replace('min(12,', 'min(5,')  # Drive limit: 5 reads in flight at most (brief)

def stretches(rows, dur):
    """rows: in-body stills of one file (t_s). Runs joined across gaps <= 120 s of missing time, plus 30 s each side."""
    ts = sorted(r['t_s'] for r in rows if r['in_body'])
    runs = []
    for t in ts:
        if runs and t - runs[-1][1] <= 180: runs[-1][1] = t
        else: runs.append([t, t])
    return [(max(0, a - 30), min(int(dur) - 1, b + 30)) for a, b in runs]

def main():
    case = sys.argv[1]; plan_only = '--plan-only' in sys.argv
    inv = json.load(open(SURVEY + '/out/inventory.json'))
    files = [f for c in inv['cases'] if c['case'] == case for f in c['files'] if f['scope'] == 'surgical_candidate']
    rows = [json.loads(l) for l in open('%s/out/inbody/%s.jsonl' % (SURVEY, case))]
    out = '%s/%s/frames' % (NP, case); os.makedirs(out, exist_ok=True)
    plan = []
    for f in sorted(files, key=lambda f: f['part_index']):
        r = [x for x in rows if x['file'] == f['name'] and x['part'] == f['part_index']] or [x for x in rows if x['part'] == f['part_index']]
        I = mp4fast.open_index(f['path'])
        for a, b in stretches(r, I.duration_s): plan.append({'part': f['part_index'], 'file': f['name'], 'from': a, 'to': b, 'idx': I})
    meta = [{k: v for k, v in p.items() if k != 'idx'} for p in plan]
    secs = sum(p['to'] - p['from'] + 1 for p in plan)
    print(case, 'stretches', len(plan), 'seconds', secs, 'minutes %.1f' % (secs / 60))
    json.dump(meta, open('%s/%s/stretches.json' % (NP, case), 'w'), indent=1)
    if plan_only: return
    jobs = []
    for s, p in enumerate(plan):
        for t in range(p['from'], p['to'] + 1):
            fp = '%s/p%d_s%02d_%05d.jpg' % (out, p['part'], s, t)
            if not os.path.exists(fp): jobs.append((p['idx'], t, fp))
    chunks = [jobs[i:i + 24] for i in range(0, len(jobs), 24)]
    lock = threading.Lock(); done = [0]; fails = []
    def run(ch):
        # one read per frame; a time whose keyframe marker does not decode (about every 16th second here) is tried again
        # once at t+1 and once at t-1 (a different keyframe), then recorded as missing. No long retry loops.
        import time as _t
        pend = ch
        for off in (0, 1, -1):
            if not pend: break
            t0 = _t.time(); nxt = []
            try: res = mp4fast.frames(pend[0][0], [max(0, t + off) for _, t, _ in pend])
            except Exception as e: print('chunk error', repr(e)[:100], flush=True); _t.sleep(10); nxt = pend; res = []
            for (I, t, fp), (t2, j, e) in zip(pend, res):
                if j is None: nxt.append((I, t, fp)); continue
                open(fp + '.tmp', 'wb').write(j); os.replace(fp + '.tmp', fp)
            print('chunk %d frames off %+d: %d missing, %.1f s, t=%d' % (len(pend), off, len(nxt), _t.time() - t0, pend[0][1]), flush=True)
            pend = nxt
        with lock:
            done[0] += 1; fails.extend(pend)
    # one file per chunk: chunk lists never mix files because jobs are in order; split at file change
    fixed = []
    for ch in chunks:
        cur = []
        for j in ch:
            if cur and cur[-1][0] is not j[0]: fixed.append(cur); cur = []
            cur.append(j)
        fixed.append(cur)
    chunks = fixed
    with ThreadPoolExecutor(1) as ex: list(ex.map(run, chunks))
    n = len([f for f in os.listdir(out) if f.endswith('.jpg')])
    print(case, 'frames on disk', n, 'failed', len(fails))
    json.dump([fp for _, _, fp in fails], open('%s/%s/frames-failed.json' % (NP, case), 'w'))
main()
