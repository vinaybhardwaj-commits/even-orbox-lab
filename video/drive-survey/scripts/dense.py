#!/usr/bin/env python3
"""Dense in-body sample: one still per 60 s (>=10 per file) of every sampleable video file, code in-body test per still.
Run from the work folder: python3 -I scripts/dense.py [--limit N]. Resumable: work/dense_files/<fileid>.json is the ledger.
Stills (320 px) are kept in work/dense/<case>/ until finish_inbody.py builds the strips and referee set."""
import json, os, sys, time, subprocess, threading, datetime, glob, random
from concurrent.futures import ThreadPoolExecutor
ROOT = os.getcwd(); sys.path.insert(0, ROOT + '/scripts')
import mp4fast, inbody
OUT = ROOT + '/out'; WORK = ROOT + '/work'; ST = WORK + '/dense'; DF = WORK + '/dense_files'
os.makedirs(ST, exist_ok=True); os.makedirs(DF, exist_ok=True); os.makedirs(OUT + '/inbody', exist_ok=True)
lock = threading.RLock(); LIM = [20]; active = [0]; cond = threading.Condition()
def now(): return datetime.datetime.now().strftime('%H:%M:%S')
def log(s):
    with lock: open(WORK + '/dense.log', 'a').write(now() + ' ' + s + '\n')
def acquire():
    with cond:
        while active[0] >= LIM[0]: cond.wait(timeout=10)
        active[0] += 1
last_err = [time.time()]
def recover():
    while True:
        time.sleep(60)
        with cond:
            if time.time() - last_err[0] > 180 and LIM[0] < 20: LIM[0] += 2; log('limit recovered to %d' % LIM[0]); cond.notify_all()
threading.Thread(target=recover, daemon=True).start()
def release():
    with cond: active[0] -= 1; cond.notify_all()
def _decode(annexb, codec='h264'):
    p = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', codec, '-i', 'pipe:0', '-frames:v', '1', '-vf', 'scale=320:-2', '-an',
                        '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '5', '-'], input=annexb, capture_output=True, timeout=60)
    return p.stdout if p.stdout[:3] == b'\xff\xd8\xff' else None
mp4fast._decode = _decode

def times_for(dur):
    if dur >= 600: ts = list(range(30, int(dur) - 5, 60))
    else: ts = [round(dur * (0.04 + 0.92 * k / 9)) for k in range(10)]
    return sorted(set(max(1, min(int(dur) - 2, t)) for t in ts))

def do_file(f):
    out = '%s/%s.json' % (DF, f['id'])
    if os.path.exists(out): return
    rec = {'id': f['id'], 'case': f['case'], 'name': f['name'], 'part_index': f.get('part_index'), 'duration_s': None, 'method': None, 'stills': [], 'error': None}
    acquire()
    try:
        I = None; err = ''
        for att in range(4):
            try: I = mp4fast.open_index(f['path']); break
            except mp4fast.Unsupported as e:
                err = str(e)[:150]
                if 'walk failed' not in err: break
                time.sleep(10 * (att + 1))
            except Exception as e: err = repr(e)[:150]; time.sleep(10)
        if I is None:
            if 'walk failed' in err or 'HTTP' in err: return   # transient: not ledgered
            rec['method'] = 'unsupported'; rec['error'] = err; rec['duration_s'] = (f.get('probe') or {}).get('duration_s')
        else:
            rec['method'] = 'fast'; rec['duration_s'] = I.duration_s
            ts = times_for(I.duration_s); os.makedirs('%s/%s' % (ST, f['case']), exist_ok=True)
            pend = list(ts); tries = 0
            while pend and tries < 3:
                tries += 1; nxt = []
                for i in range(0, len(pend), 24):
                    chunk = pend[i:i + 24]
                    try: res = mp4fast.frames(I, chunk)
                    except Exception as e:
                        log('frames error %s %s' % (f['id'][:8], repr(e)[:100])); nxt += chunk; time.sleep(5); continue
                    for t, j, e in res:
                        if j is None:
                            if '403' in e or '429' in e:
                                LIM[0] = max(4, LIM[0] // 2); last_err[0] = time.time(); log('rate error, limit %d' % LIM[0])
                            nxt.append(t); continue
                        fp = '%s/%s/%s_%05d.jpg' % (ST, f['case'], f['id'][:10], t); open(fp, 'wb').write(j)
                        ft = inbody.feats(fp)
                        rec['stills'].append({'case': f['case'], 'file': f['id'], 't_s': t, 'in_body': bool(inbody.in_body(ft)) if ft else None,
                                              'feats': {k: round(v, 3) for k, v in ft.items()} if ft else None, 'jpg': os.path.relpath(fp, ST)})
                pend = nxt
                if pend: time.sleep(8)
            rec['missing_t'] = pend
            rec['stills'].sort(key=lambda s: s['t_s'])
    except Exception as e:
        rec['error'] = repr(e)[:200]; rec['method'] = rec['method'] or 'error'
    finally: release()
    if rec['error'] and rec['method'] == 'error': return   # not ledgered: retried on next run
    open(out + '.tmp', 'w').write(json.dumps(rec)); os.replace(out + '.tmp', out)

def main():
    inv = json.load(open(OUT + '/inventory.json'))
    probes = {}
    for p in glob.glob(WORK + '/files/*.json'):
        r = json.load(open(p)); probes[r['id']] = r.get('probe')
    files = []
    for c in inv['cases']:
        for f in c['files']:
            if f['scope'] == 'surgical_candidate': f['probe'] = probes.get(f['id']); files.append(f)
    lim = int(sys.argv[sys.argv.index('--limit') + 1]) if '--limit' in sys.argv else None
    only = sys.argv[sys.argv.index('--case') + 1].split(',') if '--case' in sys.argv else None
    if only: files = [f for f in files if f['case'] in only]
    todo = [f for f in files if not os.path.exists('%s/%s.json' % (DF, f['id']))]
    if lim: todo = todo[:lim]
    log('start: %d files, %d to do' % (len(files), len(todo)))
    done_cases = set(); t0 = time.time()
    caseleft = {}
    for f in files: caseleft[f['case']] = caseleft.get(f['case'], 0) + 1
    def run(f):
        do_file(f)
        with lock:
            caseleft[f['case']] -= 1
            if caseleft[f['case']] == 0:
                done_cases.add(f['case'])
                if len(done_cases) % 25 == 0 or True:
                    log('cases complete %d of %d' % (len(done_cases), len(caseleft)))
                if len(done_cases) % 25 == 0:
                    open(OUT + '/PROGRESS.md', 'a').write('- %s INBODY dense sample: %d of %d cases complete, %.0f min elapsed, limit %d\n' % (now()[:5], len(done_cases), len(caseleft), (time.time() - t0) / 60, LIM[0]))
    with ThreadPoolExecutor(24) as ex: list(ex.map(run, todo))
    log('finished pass')
if __name__ == '__main__': main()
