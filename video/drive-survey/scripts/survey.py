#!/usr/bin/env python3
"""Drive surgical-film survey. Run: ~/.venvs/captions-qwen/bin/python -I scripts/survey.py   (from the work folder)
Frames come from ffmpeg on the Mini reading rclone serve http on 127.0.0.1:18765, JPEGs piped back over ssh. No file on the Mini."""
import json, os, re, random, subprocess, threading, time, base64, datetime, shlex, sys, urllib.parse, html, collections
from concurrent.futures import ThreadPoolExecutor

ROOT = os.getcwd()
OUT = ROOT + '/out'; WORK = ROOT + '/work'; FR = OUT + '/frames'; FD = WORK + '/files'
os.makedirs(FR, exist_ok=True); os.makedirs(FD, exist_ok=True)
MODEL = 'qwen.qwen3-vl-235b-a22b'; PRICE_IN = 0.62 / 1e6; PRICE_OUT = 3.13 / 1e6
CAP = 28.0; PORT = 18765
SSH = ['ssh', '-n', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', 'mini']
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
lock = threading.Lock()
LIMIT_SWITCH = datetime.time(13, 0)

def now(): return datetime.datetime.now(IST)
def limit():
    return 2 if now().time() < LIMIT_SWITCH else LIM[0]
cond = threading.Condition(); active = 0
def acquire():
    global active
    with cond:
        while active >= limit():
            cond.wait(timeout=20)
        active += 1
def release():
    global active
    with cond:
        active -= 1; cond.notify_all()

def atomic(path, text):
    tmp = path + '.tmp'
    open(tmp, 'w').write(text); os.replace(tmp, path)

# ---------- ledger
LEDGER = OUT + '/ledger.json'
led = json.load(open(LEDGER)) if os.path.exists(LEDGER) else {'model': MODEL, 'price_in_per_M': 0.62, 'price_out_per_M': 3.13, 'price_source': 'aws.amazon.com/bedrock/pricing ap-south-1 as recorded in demo-captions-qwen build-captions.mjs', 'cap_usd': 30, 'stop_at_usd': CAP, 'usd': 0.0, 'calls': 0, 'in_tokens': 0, 'out_tokens': 0, 'errors': 0}
def ledger_add(u):
    with lock:
        led['calls'] += 1; led['in_tokens'] += u.get('inputTokens', 0); led['out_tokens'] += u.get('outputTokens', 0)
        led['usd'] = round(led['in_tokens'] * PRICE_IN + led['out_tokens'] * PRICE_OUT, 4)
        atomic(LEDGER, json.dumps(led, indent=1))
def spend(): return led['usd']

sys.path.insert(0, ROOT + '/scripts')
import inbody, mp4fast
IDX = {}
LIM = [16]

# ---------- model
PY = os.path.expanduser('~/.venvs/captions-qwen/bin/python')
SYSTEM = ("You catalogue surgical video for a hospital. You see still frames sampled at random from one video file, grouped in windows, each labelled with its time. "
          "Rules: describe only what the frames show. Name an instrument only by its look (for example 'a long thin grasper-like tool') unless its working end is plainly visible. "
          "Do not name or describe any person's identity. Do not guess what is not visible; say 'cannot tell' when unsure. Every answer is a guess: give an honest confidence word. "
          "Answer with one JSON object and nothing else.")
SCHEMA = ('{"windows":[{"window":1,"caption":"one sentence, only what the frames show"}],'
          '"is_surgical_field":"yes|no|mixed","approach":"open|laparoscopic|endoscopic|microscope|other|cannot tell",'
          '"body_region":"...","likely_operation":"... or cannot tell","confidence":"high|medium|low",'
          '"notes":"camera outside the body, heavy bleeding, text burned into the picture, more than one operation, other"}')

def converse(content, max_tokens=2500):
    if spend() >= CAP: raise RuntimeError('spend cap reached')
    req = {'model_id': MODEL, 'region': 'ap-south-1', 'profile': 'bedrock', 'system': SYSTEM, 'max_tokens': max_tokens, 'temperature': 0.2, 'content': content}
    for att in range(2):
        p = subprocess.run([PY, '-I', ROOT + '/scripts/bedrock_converse.py'], input=json.dumps(req), capture_output=True, text=True, timeout=900)
        try: r = json.loads(p.stdout)
        except Exception: r = {'ok': False, 'error_code': 'badreply', 'error_message': (p.stderr or '')[-200:]}
        if r.get('ok'):
            ledger_add(r.get('usage', {})); return r['text']
        with lock: led['errors'] += 1
        time.sleep(5)
    raise RuntimeError('model error %s %s' % (r.get('error_code'), (r.get('error_message') or '')[:150]))

def parse_json(t):
    i = t.find('{')
    if i < 0: raise ValueError('no json')
    obj, _ = json.JSONDecoder().raw_decode(t[i:])
    return obj

# ---------- media
def url(path): return 'http://127.0.0.1:%d/%s' % (PORT, urllib.parse.quote(path))
def ssh(cmd, timeout):
    return subprocess.run(SSH + [cmd], capture_output=True, timeout=timeout)

def probe(path):
    try:
        for att in range(3):
            try: I = mp4fast.open_index(path); break
            except mp4fast.Unsupported as e:
                if 'walk failed' not in str(e) or att == 2: raise
                time.sleep(10)
        IDX[path] = I
        return {'duration_s': I.duration_s, 'width': I.w, 'height': I.h, 'fps': I.fps, 'audio': I.audio}
    except Exception as e:
        IDX.pop(path, None)
        with lock: open(WORK + '/fastpath.log', 'a').write('%s open_index %s %s\n' % (now().strftime('%H:%M:%S'), path[-60:], repr(e)[:150]))
    return probe_slow(path)

def ensure_idx(f):
    if f['path'] not in IDX:
        try:
            for att in range(3):
                try: IDX[f['path']] = mp4fast.open_index(f['path']); break
                except mp4fast.Unsupported as e:
                    if 'walk failed' not in str(e) or att == 2: raise
                    time.sleep(10)
        except Exception as e:
            with lock: open(WORK + '/fastpath.log', 'a').write('%s ensure_idx %s %s\n' % (now().strftime('%H:%M:%S'), f['path'][-60:], repr(e)[:150]))

def grab_many(f, times, prefix):
    """[(t, relpath)] for the frames that could be fetched. Fast byte-range path for mov/mp4 h264, ffmpeg seek otherwise."""
    ensure_idx(f); I = IDX.get(f['path']); got = []
    if I is not None:
        try:
            for t, j, err in mp4fast.frames(I, times):
                if j:
                    fp = '%s_s%05d.jpg' % (prefix, t); open(fp, 'wb').write(j); got.append((t, os.path.relpath(fp, OUT)))
                elif ('403' in err or '429' in err):
                    LIM[0] = max(4, LIM[0] // 2)
                    with lock: open(WORK + '/fastpath.log', 'a').write('%s rate error, limit now %d\n' % (now().strftime('%H:%M:%S'), LIM[0]))
            if got: return got
        except Exception as e:
            with lock: open(WORK + '/fastpath.log', 'a').write('%s frames %s %s\n' % (now().strftime('%H:%M:%S'), f['path'][-60:], repr(e)[:150]))
    for t in times:
        try: got.append((t, grab_one(f['path'], t, prefix)))
        except Exception: pass
    return got

def probe_slow(path):
    cmd = "/opt/homebrew/bin/ffprobe -v error -show_entries format=duration,size:stream=codec_type,width,height,avg_frame_rate -of json " + shlex.quote(url(path))
    last = ''
    for _ in range(3):
        try:
            p = ssh(cmd, 400)
            j = json.loads(p.stdout)
            v = [s for s in j['streams'] if s['codec_type'] == 'video']; a = [s for s in j['streams'] if s['codec_type'] == 'audio']
            if not v or 'duration' not in j['format']: last = 'no video stream or duration'; continue
            n, d = (v[0].get('avg_frame_rate') or '0/1').split('/')
            return {'duration_s': round(float(j['format']['duration']), 1), 'width': v[0].get('width'), 'height': v[0].get('height'),
                    'fps': round(int(n) / int(d), 2) if int(d) else None, 'audio': bool(a)}
        except Exception as e:
            last = (str(e) + ' ' + (p.stderr.decode()[-150:] if 'p' in dir() else ''))[:250]
        time.sleep(5)
    raise RuntimeError('probe failed: ' + last)

def pick_starts(fid, dur, rnd, have):
    rng = random.Random('%s:%d' % (fid, rnd))
    lo = 0.05 * dur; hi = max(lo, 0.95 * dur - 20)
    out = []; tries = 0
    while len(out) < 4 and tries < 200:
        tries += 1
        t = round(rng.uniform(lo, hi))
        if all(abs(t - h) >= 25 for h in have + out) or tries > 100: out.append(t)
    return sorted(out)

def grab(path, t, dest_prefix):
    cmd = "/opt/homebrew/bin/ffmpeg -v error -ss %d -i %s -t 20 -vf 'fps=1/4,scale=640:-2' -an -f image2pipe -c:v mjpeg -q:v 4 -" % (t, shlex.quote(url(path)))
    last = ''
    for _ in range(2):
        try:
            p = ssh(cmd, 420)
            parts = [b'\xff\xd8\xff' + x for x in p.stdout.split(b'\xff\xd8\xff')[1:]]
            if parts:
                paths = []
                for k, b in enumerate(parts[:5]):
                    fp = '%s_t%05d_%d.jpg' % (dest_prefix, t, k); open(fp, 'wb').write(b); paths.append(os.path.relpath(fp, OUT))
                return paths
            last = 'no frames: ' + p.stderr.decode()[-150:]
        except Exception as e: last = str(e)[:150]
        time.sleep(5)
    raise RuntimeError(last)

def mmss(t): return '%d:%02d' % (t // 60, t % 60)

def grab_one(path, t, prefix):
    cmd = "/opt/homebrew/bin/ffmpeg -v error -ss %d -i %s -frames:v 1 -vf 'scale=640:-2' -an -f image2pipe -c:v mjpeg -q:v 4 -" % (t, shlex.quote(url(path)))
    last = ''
    for _ in range(2):
        try:
            p = ssh(cmd, 300)
            if p.stdout[:3] == b'\xff\xd8\xff':
                fp = '%s_s%05d.jpg' % (prefix, t); open(fp, 'wb').write(p.stdout); return os.path.relpath(fp, OUT)
            last = 'no frame: ' + p.stderr.decode()[-150:]
        except Exception as e: last = str(e)[:150]
        time.sleep(5)
    raise RuntimeError(last)

def pick_singles(fid, dur, n=8):
    rng = random.Random('%s:s' % fid)
    lo = 0.05 * dur; hi = 0.95 * dur
    out = []; tries = 0
    while len(out) < n and tries < 400:
        tries += 1; t = round(rng.uniform(lo, hi))
        if all(abs(t - h) >= 20 for h in out) or tries > 200: out.append(t)
    return sorted(set(out))

def ask_file(rec, wide=False):
    content = [{'text': 'These are stills from one surgical-theatre video file of %s length: some single frames taken at random times, and possibly some 20 s windows (frames 4 s apart). Each is labelled with its time in the file. Reply with this JSON shape (one caption per window or per group of single frames): %s' % (mmss(int(rec['probe']['duration_s'])), SCHEMA) + (' ALSO add the key "procedure_kind" and choose exactly one of: laparoscopy, arthroscopy (name the joint, e.g. "arthroscopy knee"), cystoscopy or ureteroscopy, hysteroscopy, nasal or sinus endoscopy, laryngoscopy, ear endoscopy (ear canal, eardrum), spine endoscopy, open field, other endoscopy (write the name, e.g. "other: bronchoscopy"), cannot tell. Use "cannot tell" only when no anatomy at all is recognisable; if you can see a structure (for example an eardrum, a joint surface, a bladder wall, a nasal passage, bowel or peritoneum) name the kind from it, and set a lower confidence if unsure. This theatre tower films all endoscopic cases, not only laparoscopy; look for the scope view (round picture, joint cartilage, bladder wall, nasal passage, uterine cavity, bowel or peritoneal surface).' if wide else '')}]
    def add(fp, t):
        content.append({'text': 'frame at %s' % mmss(t)})
        content.append({'image_b64': base64.b64encode(open(OUT + '/' + fp, 'rb').read()).decode(), 'format': 'jpeg'})
    if rec.get('singles'):
        content.append({'text': 'Single frames:'})
        for x in rec['singles']: add(x['frame'], x['t'])
    for i, w in enumerate(rec['windows'], 1):
        content.append({'text': 'Window %d (start %s):' % (i, mmss(w['t']))})
        for k, fp in enumerate(w['frames']): add(fp, w['t'] + 4 * k)
    return parse_json(converse(content))

def needs_more(a):
    return str(a.get('confidence')).lower() == 'low' or str(a.get('is_surgical_field')).lower() in ('mixed', 'no')

def load_rec(f):
    fp = FD + '/' + f['id'] + '.json'
    if os.path.exists(fp): return json.load(open(fp))
    return {'id': f['id'], 'case': f['case'], 'name': f['name'], 'size': f['size'], 'path': f['path'], 'windows': [], 'singles': [], 'rounds': 0}
def save_rec(rec): atomic(FD + '/' + rec['id'] + '.json', json.dumps(rec, indent=1))

def do_singles(f):
    rec = load_rec(f)
    if rec.get('single_done'): return rec
    try:
        rec['probe'] = rec.get('probe') or probe(f['path'])
        dur = rec['probe']['duration_s']
        if dur < 8: raise RuntimeError('file too short (%ss)' % dur)
        prefix = FR + '/' + f['case'] + '/' + f['name'].split('.')[0]
        os.makedirs(FR + '/' + f['case'], exist_ok=True)
        errs = []
        want = [t for t in pick_singles(f['id'], dur) if not any(x['t'] == t for x in rec['singles'])]
        for t, fr in grab_many(f, want, prefix): rec['singles'].append({'t': t, 'frame': fr})
        if len(rec['singles']) < 3: raise RuntimeError('frames not readable: ' + (errs[0] if errs else 'few'))
        rec['singles'].sort(key=lambda x: x['t'])
        rec['rounds'] = 1
        rec['answer'] = ask_file(rec); rec.pop('not_sampled', None)
    except Exception as e:
        rec['not_sampled'] = str(e)[:300]
    rec['single_done'] = True; rec['spend_after'] = spend()
    save_rec(rec); return rec

def do_windows(f, rec):
    # second pass: 4 random 20 s windows, then (if still unsure) 4 more; at most 3 rounds in all
    if rec.get('windows_done') or rec.get('not_sampled'): return rec
    try:
        dur = rec['probe']['duration_s']
        prefix = FR + '/' + f['case'] + '/' + f['name'].split('.')[0]
        for rnd in (1, 2):
            starts = pick_starts(f['id'], dur, rnd, [w['t'] for w in rec['windows']])
            for t in starts:
                try: rec['windows'].append({'t': t, 'round': rnd, 'frames': grab(f['path'], t, prefix)})
                except Exception as e: rec['window_error'] = str(e)[:150]
            rec['rounds'] += 1
            rec['answer'] = ask_file(rec, True)
            if not needs_more(rec['answer']): break
    except Exception as e:
        rec['window_error'] = str(e)[:300]
    rec['windows_done'] = True; rec['spend_after'] = spend()
    save_rec(rec); return rec


def do_inbody(f, rec):
    """Pass 2: new random times, keep only frames that pass the in-body test (code), until 6 kept or 24 tries; then the wide question."""
    if rec.get('inbody_done') or rec.get('not_sampled'): return rec
    dur = rec['probe']['duration_s']
    prefix = FR + '/' + f['case'] + '/' + f['name'].split('.')[0]
    rng = random.Random('%s:b' % f['id'])
    times = []; tries = 0
    while len(times) < 24 and tries < 600:
        tries += 1; t = round(rng.uniform(0.05 * dur, 0.95 * dur))
        if all(abs(t - h) >= 15 for h in times + [x['t'] for x in rec['singles']]) or tries > 300: times.append(t)
    kept = rec.setdefault('inbody', {'tries': 0, 'kept': [], 'rejected': 0, 'grab_errors': 0})
    done_t = {x['t'] for x in kept['kept']}
    while len(kept['kept']) < 6 and kept['tries'] < len(times):
        batch = times[kept['tries']:kept['tries'] + 8]
        got = grab_many(f, batch, prefix + '_b')
        kept['tries'] += len(batch); kept['grab_errors'] += len(batch) - len(got)
        for t, fp in got:
            if len(kept['kept']) >= 6: break
            if inbody.in_body(inbody.feats(OUT + '/' + fp)): kept['kept'].append({'t': t, 'frame': fp})
            else:
                kept['rejected'] += 1
                try: os.remove(OUT + '/' + fp)
                except OSError: pass
        save_rec(rec)
    if not kept['kept']:
        rec['answer'] = {'is_surgical_field': 'no', 'approach': 'cannot tell', 'body_region': 'cannot tell', 'likely_operation': 'cannot tell (no surgical picture found)',
                         'confidence': 'n/a', 'notes': 'no surgical picture found: 0 in-body frames in %d tries; file length %.2f h' % (kept['tries'], dur / 3600), 'procedure_kind': 'cannot tell', 'no_picture': True}
    else:
        tmp = dict(rec, singles=sorted(kept['kept'], key=lambda x: x['t']), windows=[])
        try:
            a = ask_file(tmp, True); a['inbody_frames'] = len(kept['kept']); a['inbody_tries'] = kept['tries']; rec['answer'] = a
        except Exception as e: rec['inbody_error'] = str(e)[:200]
    rec['inbody_done'] = True; rec['spend_after'] = spend(); save_rec(rec); return rec

def wants_pass2(r):
    if r.get('not_sampled') or not r.get('answer') or r.get('inbody_done'): return False
    a = r['answer']; op = str(a.get('likely_operation', '')).lower().strip()
    return needs_more(a) or (not op) or 'cannot tell' in op

def case_answer(c, recs):
    ok = [r for r in recs if r.get('answer')]
    if not ok: return None
    if len(ok) == 1: return dict(ok[0]['answer'], basis='single file')
    lines = []
    for r in sorted(ok, key=lambda r: r['name']):
        a = r['answer']; lines.append('Part %s (%s long): field=%s approach=%s region=%s operation=%s confidence=%s notes=%s' % (
            r['name'].split('.')[0], mmss(int(r['probe']['duration_s'])), a.get('is_surgical_field'), a.get('approach'), a.get('body_region'), a.get('likely_operation'), a.get('confidence'), a.get('notes')))
    txt = ('These are the answers for the parts of ONE surgical case, in order. Give one case-level answer. Do not add what the parts do not say. Reply with JSON only: '
           '{"is_surgical_field":"yes|no|mixed","approach":"open|laparoscopic|endoscopic|microscope|other|cannot tell","body_region":"...","likely_operation":"... or cannot tell","confidence":"high|medium|low","notes":"..."}\n' + '\n'.join(lines))
    try: return dict(parse_json(converse([{'text': txt}], 800)), basis='%d parts' % len(ok))
    except Exception as e: return dict(ok[0]['answer'], basis='first part only (case call failed: %s)' % str(e)[:80])


# ---------- booking record and read-against-record rules (code, no model)
BOOK = {}
def load_book():
    p = OUT + '/bookings.tsv'
    if os.path.exists(p):
        L = open(p).read().split('\n'); H = L[0].split('\t')
        for l in L[1:]:
            if l.strip():
                d = dict(zip(H, l.split('\t'))); BOOK[d['case_key']] = d
LAPAPP = {'laparoscopic', 'endoscopic'}; ENDOAPP = {'endoscopic', 'other'}; ARTHAPP = {'endoscopic', 'other', 'laparoscopic'}
RULES = [  # family, approach answers that fit, operation words (agrees), region words (partly)
 ('lap cholecystectomy', LAPAPP, 'chole|gallbladder|gall bladder|biliary', 'abdom|gallbladder|liver|biliary|upper'),
 ('lap hernia', LAPAPP, 'hernia|inguinal|mesh|tapp|tep', 'abdom|groin|inguinal'),
 ('lap appendix', LAPAPP, 'append', 'abdom|right lower|appendix'),
 ('gynae laparoscopy', LAPAPP, 'ovar|uter|hysterectom|myomect|fibroid|salping|tubal|adnex|endometrio|gynae|gynec|pelvi|cyst', 'pelvi|uter|ovar|gynae|gynec|abdom'),
 ('lap other', LAPAPP, '(from the recorded operation words)', 'abdom|pelvi'),
 ('hysteroscopy', ENDOAPP, 'hysterosc|polyp|fibroid|septum|uter|endometri|adhesi', 'uter|cervi|endometri|gynae|gynec|pelvi'),
 ('arthroscopy knee', ARTHAPP, 'knee|menisc|acl|cruciate|patell|chondr', 'knee|joint|arthro'),
 ('arthroscopy shoulder', ARTHAPP, 'shoulder|rotator|labr|bankart|acromi|glenohum|slap', 'shoulder|joint|arthro'),
 ('arthroscopy other', ARTHAPP, 'arthrosc|ankle|hip|elbow|wrist', 'joint|ankle|hip|elbow|wrist|arthro'),
 ('ENT endoscopic', ENDOAPP, 'sinus|nasal|fess|septo|turbinate|nose|laryng|polyp|adenoid|ear|tonsil|sphenoid|ethmoid|maxillary', 'nose|nasal|sinus|ent|throat|laryn|head|ear'),
 ('cystoscopy or ureteroscopy', ENDOAPP, 'cystosc|ureterosc|ureter|bladder|lithotrip|stone|calcul|urethr|stent|kidney|turbt|turp', 'bladder|ureter|urinary|urolog|kidney|urethr'),
 ('TURP', ENDOAPP, 'turp|prostat|resect|bladder|urethr', 'prostat|bladder|urinary|urolog|urethr'),
 ('other (...)', None, '(words from the bracket in the family)', ''),
]
STOP = set('with without repair surgery laparoscopic endoscopic mode stated under major minor right left unilateral bilateral package'.split())
def verdict(case, a):
    b = BOOK.get(case)
    if not b or not b.get('operation') or b.get('family') in ('', 'unknown', None): return 'no record'
    if not a: return ''
    fam = b['family']; ap = str(a.get('approach', '')).lower().strip()
    op = str(a.get('likely_operation', '')).lower(); rg = str(a.get('body_region', '')).lower() + ' ' + str(a.get('procedure_kind', '')).lower()
    optell = (not op.strip()) or 'cannot tell' in op
    rule = next((r for r in RULES if fam.startswith(r[0]) and r[0] not in ('lap other', 'other (...)')), None)
    if fam.startswith('other'):
        words = [w for w in re.findall(r'[a-z]{5,}', (fam + ' ' + b.get('operation', '')).lower()) if w not in STOP]
        opkw = '|'.join(map(re.escape, words)) or 'zzzz'; fit = True; regkw = ''
    elif fam.startswith('lap other'):
        words = [w for w in re.findall(r'[a-z]{5,}', (fam + ' ' + b.get('operation', '')).lower()) if w not in STOP]
        opkw = '|'.join(map(re.escape, words)) or 'zzzz'; fit = ap in LAPAPP; regkw = 'abdom|pelvi'
    elif rule:
        opkw = rule[2]; regkw = rule[3]; fit = ap in rule[1]
    else:
        return 'no record'
    if ap == 'cannot tell' and optell: return 'cannot read'
    opm = (not optell) and re.search(opkw, op + ' ' + rg)
    if fam.startswith('other'): return 'agrees' if opm else ('partly' if optell else 'differs')
    if opm and fit: return 'agrees'
    if opm: return 'partly'
    if fit and (optell or (regkw and re.search(regkw, rg + ' ' + op))): return 'partly'
    if ap == 'cannot tell': return 'cannot read'
    return 'differs'

RULE_HTML = ('<h3>How "read against record" is decided (code rules, no model call)</h3><ul>'
 '<li><b>no record</b>: the booking row has no operation, or its family is "unknown". Nothing to compare.</li>'
 '<li><b>agrees</b>: the model approach fits the family AND the model operation or kind names something from the family word list.</li>'
 '<li><b>partly</b>: approach fits and the operation is "cannot tell" or only the body region fits; or the operation words fit but the approach does not.</li>'
 '<li><b>differs</b>: the model names an operation or region that is not in the family list, or the approach does not fit.</li>'
 '<li><b>cannot read</b> (extra label): the model said "cannot tell" for both approach and operation.</li>'
 '<li>Approach that fits: laparoscopy families accept laparoscopic or endoscopic; hysteroscopy, ENT, cystoscopy/ureteroscopy and TURP accept endoscopic or other; arthroscopy accepts endoscopic, laparoscopic or other. The "other (...)" and "lap other" families compare words taken from the recorded operation.</li>'
 '</ul><table border=1 cellpadding=3><tr><th>family</th><th>operation words that count as agreeing</th><th>region words that count as partly</th></tr>' + ''.join('<tr><td>%s</td><td>%s</td><td>%s</td></tr>' % (r[0], r[2], r[3]) for r in RULES) + '</table>')

# ---------- reports
cases_done = {}   # case -> dict(first=..., final=...)
def srow(c, recs, ans, stage):
    pr = [r.get('probe') for r in recs if r.get('probe')]
    return {'case': c['case'], 'stage': stage, 'film': c['film'], 'parts': [r['name'] for r in recs], 'sizes': [r['size'] for r in recs],
            'lengths_s': [p['duration_s'] for p in pr], 'picture': sorted({'%sx%s' % (p['width'], p['height']) for p in pr}),
            'audio': [p['audio'] for p in pr], 'answer': ans, 'window_times': {r['name']: {'singles': [x['t'] for x in r.get('singles', [])], 'windows': [w['t'] for w in r['windows']]} for r in recs},
            'rounds': {r['name']: r['rounds'] for r in recs}, 'not_sampled': {r['name']: r['not_sampled'] for r in recs if r.get('not_sampled')},
            'spend_usd': spend(), 'time': now().strftime('%H:%M:%S')}

def load_all_recs():
    return {x[:-5]: json.load(open(FD + '/' + x)) for x in os.listdir(FD) if x.endswith('.json')}

def write_reports(inv, total_cases, force_line=True):
    with lock:
        allr = load_all_recs()
        rows = []
        for c in inv:
            cd = cases_done.get(c['case'])
            if not cd: continue
            recs = [allr[f['id']] for f in c['files'] if f['id'] in allr and f['scope'] == 'surgical_candidate']
            a = cd.get('final') or cd.get('first')
            fr = []
            for r in recs:
                fr += [x['frame'] for x in r.get('inbody', {}).get('kept', [])]
                fr += [x['frame'] for x in r.get('singles', [])]
                for w in r['windows']: fr += w['frames']
            rows.append((c, recs, a, fr))
        rows.sort(key=lambda x: str(x[0]['date_time'] or ''), reverse=True)
        ap = collections.Counter(str((r[2] or {}).get('approach', 'not sampled')).lower() for r in rows)
        cf = collections.Counter(str((r[2] or {}).get('confidence', 'n/a')).lower() for r in rows)
        hours = sum(p.get('probe', {}).get('duration_s', 0) for r in allr.values() for p in [r]) / 3600
        tsv = ['case\tfilm\tdate_time\tparts\tlength_h\tpicture\taudio\tis_surgical_field\tapproach\tbody_region\tlikely_operation\tprocedure_kind\tconfidence\tbasis\tnotes\trounds\trecorded_operation\trecord_family\tread_against_record']
        h = []; vc = collections.Counter()
        for c, recs, a, fr in rows:
            a = a or {}
            vd = verdict(c['case'], a if a else None)
            L = sum(r.get('probe', {}).get('duration_s', 0) for r in recs) / 3600
            pics = sorted({'%sx%s' % (r['probe']['width'], r['probe']['height']) for r in recs if r.get('probe')})
            au = 'yes' if any(r.get('probe', {}).get('audio') for r in recs) else 'no'
            tsv.append('\t'.join(str(x).replace('\t', ' ').replace('\n', ' ') for x in [c['case'], c['film'], c['date_time'], len(recs), '%.2f' % L, ','.join(pics), au, a.get('is_surgical_field', ''), a.get('approach', ''), a.get('body_region', ''), a.get('likely_operation', ''), a.get('procedure_kind', ''), a.get('confidence', ''), a.get('basis', ''), a.get('notes', ''), sum(r['rounds'] for r in recs), BOOK.get(c['case'], {}).get('operation', ''), BOOK.get(c['case'], {}).get('family', ''), vd]))
            thumbs = ''
            sel = fr[:8]
            for fp in sel: thumbs += '<a href="%s"><img src="%s" width="80" loading="lazy"></a>' % (fp, fp)
            bk = BOOK.get(c['case'], {})
            col = {'agrees': '#cfe8cf', 'partly': '#f5ecc0', 'differs': '#f2c9c9', 'no record': '#e4e4e4', 'cannot read': '#dcdcf0'}.get(vd, '')
            h.append('<tr><td>%s<br>%s</td><td>%.2f h<br>%d part(s)</td><td>%s</td><td>%s<br>%s</td><td>%s</td><td>%s<br>%s</td><td>%s</td><td>%s<br><i>%s</i></td><td style="background:%s"><b>%s</b></td><td class=t>%s</td></tr>' % (
                c['case'], c['film'], L, len(recs), html.escape(str(a.get('approach', 'not sampled'))), html.escape(str(a.get('body_region', ''))), html.escape(str(a.get('procedure_kind', ''))), html.escape(str(a.get('likely_operation', ''))), html.escape(str(a.get('confidence', ''))), html.escape(str(a.get('is_surgical_field', ''))), html.escape(str(a.get('notes', ''))), html.escape(bk.get('operation', '')), html.escape(bk.get('family', '')), col, html.escape(vd or '...'), thumbs))
            if a: vc[vd] += 1
        atomic(OUT + '/survey.tsv', '\n'.join(tsv) + '\n')
        page = ('<!doctype html><meta charset=utf-8><title>Drive surgical film survey</title><style>body{font:13px sans-serif}td{border-top:1px solid #ccc;vertical-align:top;padding:3px}.t{white-space:nowrap}</style>'
                '<h2>Surgical film survey (guesses by an image model; each row carries its own confidence)</h2><p>Updated %s IST. Cases %d of %d. Hours sampled files: %.1f. Spend USD %.2f.<br>By approach: %s<br>By confidence: %s</p>'
                '<p><b>Recorded operation family (all %d cases with a booking file row):</b> %s<br><b>Read against record, cases read so far:</b> %s</p>'
                '<table><tr><th>case</th><th>length</th><th>approach / region / kind</th><th>likely operation (model)</th><th>confidence / field</th><th>notes</th><th>recorded operation / family</th><th>read against record</th><th>sampled frames (click for large)</th></tr>%s</table>'
                '%s') % (
            now().strftime('%H:%M'), len(rows), total_cases, hours, spend(), dict(ap), dict(cf), len(BOOK), dict(collections.Counter(b.get('family') or 'no record / no number' for b in BOOK.values()).most_common()), dict(vc), ''.join(h), RULE_HTML)
        atomic(OUT + '/index.html', page)
        if force_line:
            with open(OUT + '/PROGRESS.md', 'a') as o:
                o.write('- %s cases answered %d of %d; by approach %s; by confidence %s; spend USD %.2f; files in flight limit %d\n' % (now().strftime('%H:%M'), len(rows), total_cases, dict(ap), dict(cf), spend(), limit()))

def main():
    inv = json.load(open(OUT + '/inventory.json'))['cases']
    inv = [c for c in inv if any(f['scope'] == 'surgical_candidate' for f in c['files'])]
    total = len(inv)
    def sfiles(c): return [f for f in c['files'] if f['scope'] == 'surgical_candidate']
    def first_file(c):
        fs = sfiles(c)
        if c['film'] == 'lap' and all(re.match(r'^\d{6}-\d{3}\.mov$', f['name']) for f in fs): return sorted(fs, key=lambda f: f['name'])[0]
        return max(fs, key=lambda f: f['size'])
    load_book()
    order = sorted(inv, key=lambda c: (verdict(c['case'], {'approach': 'x'}) != 'no record', c['film'] != 'lap', -int(c['date_time'][:8]) if c['date_time'] else 0))
    since = [0]
    st = json.load(open(WORK + '/state.json')) if os.path.exists(WORK + '/state.json') else {'jsonl_first': [], 'jsonl_final': []}
    def tick(n=10):
        with lock:
            since[0] += 1; flush = since[0] >= n
            if flush: since[0] = 0
        if flush: write_reports(inv, total)
    def savestate():
        with lock: atomic(WORK + '/state.json', json.dumps(st))
    def emit(c, recs, a, stage):
        with lock: open(OUT + '/survey.jsonl', 'a').write(json.dumps(srow(c, recs, a, stage)) + '\n')
    for c in inv:
        r = os.path.exists(FD + '/' + first_file(c)['id'] + '.json') and load_rec(first_file(c))
        if r and r.get('single_done') and r.get('answer'):
            cases_done[c['case']] = {'first': dict(r['answer'], basis='first part' + (', singles + windows' if r.get('windows') else ', 8 single frames'))}
    pool = ThreadPoolExecutor(max_workers=20)
    # pass 1 (one file per case, 8 single frames) interleaved with pass 2 (in-body frames, wide question)
    def p2(c):
        f = first_file(c); r = load_rec(f)
        if not wants_pass2(r): return
        acquire()
        try: r = do_inbody(f, r)
        finally: release()
        a = dict(r['answer'], basis='first part, in-body frames')
        with lock: cases_done.setdefault(c['case'], {})['first'] = a
        emit(c, [r], a, 'first+inbody'); tick()
    def p2b(c):
        f = first_file(c); r = load_rec(f); ib = r.get('inbody') or {}
        if not (r.get('inbody_done') and ib.get('kept') and not r.get('reasked')
                and str((r.get('answer') or {}).get('procedure_kind', '')).lower().startswith('cannot tell')): return
        acquire()
        try:
            tmp = dict(r, singles=sorted(ib['kept'], key=lambda x: x['t']), windows=[])
            a = ask_file(tmp, True); a['inbody_frames'] = len(ib['kept']); a['inbody_tries'] = ib['tries']; r['answer'] = a; r['reasked'] = True; save_rec(r)
        finally: release()
        a = dict(r['answer'], basis='first part, in-body frames, wider list')
        with lock: cases_done.setdefault(c['case'], {})['first'] = a
        emit(c, [r], a, 'first+inbody2'); tick()
    def p1(c):
        f = first_file(c)
        acquire()
        try: r = do_singles(f)
        finally: release()
        a = dict(r['answer'], basis='first part, 8 single frames') if r.get('answer') else None
        with lock: cases_done[c['case']] = {'first': a}
        if c['case'] not in st['jsonl_first']:
            emit(c, [r], a, 'first'); st['jsonl_first'].append(c['case']); savestate()
        tick()
        p2(c)
    read_now = [c for c in order if load_rec(first_file(c)).get('single_done') and wants_pass2(load_rec(first_file(c)))]
    todo = [c for c in order if not load_rec(first_file(c)).get('single_done')]
    jobs = [(p2b, c) for c in order]; i = j = 0
    while i < len(read_now) or j < len(todo):
        if i < len(read_now): jobs.append((p2, read_now[i])); i += 1
        if j < len(todo): jobs.append((p1, todo[j])); j += 1
    list(pool.map(lambda x: safe(x[0], x[1]), jobs))
    write_reports(inv, total)
    # pass 3: other parts, 8 single frames each, then one case call
    def p3(c):
        ff = first_file(c); rest = [f for f in sfiles(c) if f['id'] != ff['id']]
        recs = [load_rec(ff)]
        if not rest:
            with lock: cases_done[c['case']]['final'] = cases_done[c['case']].get('first')
            return
        for f in rest:
            acquire()
            try: recs.append(do_singles(f))
            finally: release()
        ans = case_answer(c, recs)
        with lock: cases_done[c['case']]['final'] = ans
        emit(c, recs, ans, 'final'); tick()
    multi = [c for c in order if len(sfiles(c)) > 1]
    list(pool.map(lambda c: safe(p3, c), multi))
    write_reports(inv, total)
    atomic(WORK + '/survey.finished', now().isoformat())

def safe(fn, c):
    try: fn(c)
    except Exception as e:
        with open(WORK + '/errors.log', 'a') as o: o.write('%s %s %s\n' % (now().isoformat(), c['case'], repr(e)[:300]))

if __name__ == '__main__':
    main()
