#!/usr/bin/env python3
"""Note pilot step 1a (replaces notepilot-frames.py): copy one part at a time whole to t4 as ONE sequential GET (curl on the Mini against the
rclone server, bytes piped over ssh to t4; nothing is written on the Mini), cut 1 frame per second with ffmpeg for the in-body stretches
(seek per stretch), count, delete the temporary copy. Usage: python3 -I notepilot-cut.py <case>. Never opens notes.json.
Plan comes from <case>/stretches.json (written by notepilot-frames.py --plan-only from survey out/inbody/<case>.jsonl)."""
import json, os, shutil, subprocess, sys, time, urllib.parse, datetime
NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot')
SURVEY = os.path.expanduser('~/eta-data/orbox-staging/film/drive-survey')
KEEP_FREE = 30 * 2**30
def prog(s): open(NP + '/PROGRESS.md', 'a').write('%s %s\n' % (datetime.datetime.now().strftime('%H:%M'), s))
case = sys.argv[1]
inv = json.load(open(SURVEY + '/out/inventory.json'))
files = {f['part_index']: f for c in inv['cases'] if c['case'] == case for f in c['files'] if f['scope'] == 'surgical_candidate'}
st = json.load(open('%s/%s/stretches.json' % (NP, case)))
tmp = '%s/%s/tmp' % (NP, case); out = '%s/%s/frames' % (NP, case); os.makedirs(tmp, exist_ok=True); os.makedirs(out, exist_ok=True)
report = []
for part in sorted({s['part'] for s in st}):
    f = files[part]; idx = [i for i, s in enumerate(st) if s['part'] == part]
    want = sum(st[i]['to'] - st[i]['from'] + 1 for i in idx)
    have = sum(1 for i in idx for t in range(st[i]['from'], st[i]['to'] + 1) if os.path.exists('%s/p%d_s%02d_%05d.jpg' % (out, part, i, t)))
    if have == want: report.append((part, want, have)); continue
    free = shutil.disk_usage(NP).free
    if free < KEEP_FREE + f['size']: prog('%s part %d: STOP, free %.1f GB is not enough for %.1f GB plus 30 GB' % (case, part, free / 2**30, f['size'] / 2**30)); sys.exit(6)
    local = '%s/part%d.mov' % (tmp, part)
    url = 'http://127.0.0.1:18765/' + urllib.parse.quote(f['path'])
    t0 = time.time()
    with open(local, 'wb') as fh:
        p = subprocess.run(['ssh', '-n', '-o', 'BatchMode=yes', 'mini', "curl -sS -f '%s'" % url], stdout=fh, stderr=subprocess.PIPE)
    dt = time.time() - t0; got = os.path.getsize(local)
    if p.returncode != 0 or got != f['size']:
        prog('%s part %d: copy FAILED rc=%d got %d of %d bytes %s' % (case, part, p.returncode, got, f['size'], p.stderr[-150:].decode('latin1')))
        os.remove(local); sys.exit(7)
    mbs = got / dt / 1e6
    prog('%s part %d: whole-part copy %.2f GB in %.0f s = %.2f MB/s (one sequential GET)' % (case, part, got / 2**30, dt, mbs))
    for i in idx:
        s = st[i]; n = s['to'] - s['from'] + 1
        subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-ss', str(s['from']), '-i', local, '-t', str(n), '-vf', 'fps=1,scale=640:-2', '-an',
                        '-q:v', '4', '-start_number', str(s['from']), '%s/p%d_s%02d_%%05d.jpg' % (out, part, i)], check=True)
    have = sum(1 for i in idx for t in range(st[i]['from'], st[i]['to'] + 1) if os.path.exists('%s/p%d_s%02d_%05d.jpg' % (out, part, i, t)))
    os.remove(local)
    prog('%s part %d: %d of %d frames cut, temporary copy removed, free %.0f GB' % (case, part, have, want, shutil.disk_usage(NP).free / 2**30))
    report.append((part, want, have))
    if mbs < 3 and case != 'C118': prog('%s: copy rate below 3 MB/s; continuing with C118 only as ordered' % case); sys.exit(8)
print(case, report)
prog('%s step 1 frames done: %s' % (case, ' '.join('p%d %d/%d' % r for r in report)))
