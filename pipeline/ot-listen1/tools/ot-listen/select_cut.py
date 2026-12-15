"""LISTEN-1 step 2 (FIX-1): read Silero scan JSON, pick Part A windows and the Part B case, cut wavs, regate every delivered wav
standalone, write keys.  Usage: select_cut.py ADMINROOT OUTROOT   (seed 20261030; scan under ADMINROOT/work, keys to ADMINROOT/key)"""
import json, os, sys, random, subprocess, collections, math, wave, datetime as D
import numpy as np
sys.dont_write_bytecode = True
ADM, O = sys.argv[1], sys.argv[2]; W, K = f'{ADM}/work', f'{ADM}/key'; SEED = 20261030
CUT = D.datetime(2026, 10, 26, 7, 26, tzinfo=D.timezone.utc)   # real C-Media cutover, 26 Oct 12:56 IST
GATE_PY, GATE_DIR = os.path.expanduser('~/venvs/ot-drain/bin/python'), os.path.expanduser('~/wt/ot-listen1-build/tools/ot-speech-gate')
rnd = random.Random(SEED); CAP = 90
ts = lambda st: D.datetime.fromisoformat(st.replace('Z', '+00:00'))
ist = lambda x: (D.datetime.fromtimestamp(x, D.timezone.utc) + D.timedelta(hours=5, minutes=30)).strftime('%Y-%m-%d %H:%M')
rows = []
for l in open(f'{W}/scan_list.tsv'):
    cid, path, fl, _era, day, hour, st = l.rstrip('\n').split('\t')
    j = f'{W}/scan/json/{os.path.basename(path)}.json'
    if not os.path.exists(j): continue
    s = json.load(open(j))
    rows.append(dict(id=cid, path=path, fl=fl, era='cmedia' if ts(st) >= CUT else 'tonor', day=day, hour=int(hour), start=st,
                     dur=s['duration_s'], speech_s=s['speech_s'], frac=s['speech_frac'], segs=s['segments']))
EXCL = set(open(f'{W}/excl_ids.txt').read().split())
def in_case_block(r):   # FIX-2 N2: the Part B block (28 Oct 12:50-16:40 IST) is out of the Part A pool
    return ist(ts(r['start']).timestamp())[:10] == '2026-10-28' and '12:50' <= ist(ts(r['start']).timestamp())[11:] < '16:40'
def regate(path):
    o = subprocess.run([GATE_PY, '-m', 'speech_gate', path, '--threshold', '0.5'], cwd=GATE_DIR, capture_output=True, text=True, check=True)
    return json.loads(o.stdout)['speech_s']
def tolerant_wav(x, out):
    x = np.concatenate([x, np.zeros(max(0, 480000 - len(x)))])[:480000] if len(x) < 480000 else x
    with wave.open(out, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(np.clip(x * 32768, -32768, 32767).astype('<i2').tobytes())
    os.chmod(out, 0o600)
def decode(path):
    p = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], capture_output=True, check=True)
    return np.frombuffer(p.stdout, dtype='<f4').astype(np.float64)
def overlap(segs, a, b): return sum(max(0.0, min(e, b) - max(s, a)) for s, e in segs)

# ---------- Part A: whole scan pool, corrected era; a candidate passes only if its delivered wav has >= 3 s speech standalone
cands = []
for r in rows:
    if not (6 <= r['hour'] < 20 and '2026-10-22' <= r['day'] <= '2026-10-29') or r['id'] in EXCL or in_case_block(r) or r['speech_s'] <= 0 or not r['segs']: continue
    s, e = max(r['segs'], key=lambda x: x[1] - x[0])
    off = min(max(0.0, (s + e) / 2 - 15), max(0.0, r['dur'] - 30)); sp = overlap(r['segs'], off, off + 30)
    if sp >= 3.0: cands.append(dict(r, off=round(off, 3), wsp=round(sp, 3), wfrac=round(sp / 30, 4)))
meta = dict(seed=SEED, era_rule='cmedia iff started_at >= 2026-10-26T07:26Z (26 Oct 12:56 IST)', scanned=len(rows), with_speech_chunkgate=len(cands),
            picks={}, regate_rejects=0)
TMP = f'{W}/tmp.wav'; chosen = []
for era, n in (('cmedia', 40), ('tonor', 20)):
    pool = sorted([c for c in cands if c['era'] == era], key=lambda c: (c['wfrac'], c['id']))
    q = [pool[i * len(pool) // 4:(i + 1) * len(pool) // 4] for i in range(4)]
    sizes = [len(x) for x in q]; per = n // 4; got = []; picked = []
    for qi, qq in enumerate(q):
        rnd.shuffle(qq); seen = collections.Counter(); k = 0
        while qq and k < per:   # greedy toward unseen hour then unseen day; next candidate if the standalone gate fails
            qq.sort(key=lambda c: (seen[c['hour']], seen[c['day']], c['id']))
            c = qq.pop(0)
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f"{c['off']:.3f}", '-i', c['path'], '-t', '30', '-af', 'apad=whole_dur=30', '-t', '30', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-map_metadata', '-1', TMP], check=True)
            sa = regate(TMP)
            if sa < 3.0: meta['regate_rejects'] += 1; continue
            seen[c['hour']] += 1; seen[c['day']] += 1; c.update(q=qi + 1, standalone=sa); got.append(c); k += 1
        picked.append(k)
    leftover = [dict(c, q=qi + 1) for qi, qq in enumerate(q) for c in qq]   # quartile came up short: fill from the era's other leftovers, least-seen hour first
    fills = 0; seen_all = collections.Counter(c['hour'] for c in got)
    while len(got) < n and leftover:
        leftover.sort(key=lambda c: (seen_all[c['hour']], c['id'])); c = leftover.pop(0)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f"{c['off']:.3f}", '-i', c['path'], '-t', '30', '-af', 'apad=whole_dur=30', '-t', '30', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-map_metadata', '-1', TMP], check=True)
        sa = regate(TMP)
        if sa < 3.0: meta['regate_rejects'] += 1; continue
        seen_all[c['hour']] += 1; c.update(standalone=sa); got.append(c); fills += 1
    meta['picks'][era] = dict(pool=len(pool), quartile_sizes=sizes, picked_per_quartile=picked, filled_from_other_quartiles=fills, got=len(got))
    chosen += got
os.path.exists(TMP) and os.remove(TMP)
rnd.shuffle(chosen)
sys.path.insert(0, os.path.expanduser('~/wt/orb2-aq/src'))
import metrics as M
with open(f'{K}/A-KEY-ADMIN-ONLY.tsv', 'w') as f:
    f.write('label\tchunk_id\twindow_offset_s\tera\tday_ist\thour_ist\tsilero_speech_s\tsilero_speech_frac\tsnr_db\tchunk_speech_frac\tquartile\tstandalone_speech_s\n')
    for i, c in enumerate(chosen, 1):
        lab = f'A{i}'; out = f'{O}/wavs/{lab}.wav'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f"{c['off']:.3f}", '-i', c['path'], '-t', '30', '-af', 'apad=whole_dur=30', '-t', '30', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:a', '+bitexact', out], check=True)
        os.chmod(out, 0o600)
        c['standalone'] = regate(out)   # final file, fresh state
        m = M.metrics(M.load(out)); snr = '' if math.isnan(m['snr_db']) else round(m['snr_db'], 1)
        f.write('\t'.join(map(str, [lab, c['id'], c['off'], c['era'], c['day'], c['hour'], c['wsp'], c['wfrac'], snr, c['frac'], c['q'], c['standalone']])) + '\n')
meta['A_n'] = len(chosen); meta['A_per_era'] = {e: sum(c['era'] == e for c in chosen) for e in ('cmedia', 'tonor')}
meta['A_min_standalone_speech_s'] = min(c['standalone'] for c in chosen)

# ---------- Part B: spans, not a grid
t = lambda r: ts(r['start']).timestamp()
bch = sorted([r for r in rows if 'B' in r['fl']], key=lambda r: r['start'])
chains = []
for r in bch:
    if chains and t(r) - (t(chains[-1][-1]) + chains[-1][-1]['dur']) <= 600 and r['day'] == chains[-1][-1]['day']: chains[-1].append(r)
    else: chains.append([r])
best, used = None, None
for bar in (1200, 600):   # brief's bar 20 min; none reaches it, so 10 min (accepted)
    for ch in chains:
        for i in range(len(ch)):
            tot = 0
            for j in range(i, len(ch)):
                tot += ch[j]['speech_s']
                if tot >= bar:
                    dens = tot / (t(ch[j]) + ch[j]['dur'] - t(ch[i]))
                    if best is None or dens > best[0]: best = (dens, ch[i:j + 1], tot)
                    break
    if best: used = bar; break
meta['case_bar_s_used'] = used; meta['case_search_block'] = dict(start_ist=ist(t(best[1][0])), end_ist=ist(t(best[1][-1]) + best[1][-1]['dur']), speech_min=round(best[2] / 60, 1), chunks=len(best[1]))
day = best[1][0]['day']
case = [r for r in bch if r['day'] == day and '12:50' <= ist(t(r))[11:] < '16:40']   # extended per FIX-1 F6
# contiguous runs (manifest gap < 2 s); a span never crosses a run end
runs = []
for r in case:
    if runs and abs(t(r) - (t(runs[-1][-1]) + runs[-1][-1]['dur'])) < 2.0: runs[-1].append(r)
    else: runs.append([r])
cands_b = []; nspans = 0
for run in runs:   # 30-s context windows: start at first unconsumed span (minus 0.3 s), consume spans ending inside; a straddler starts the next window
    off = 0.0; segs = []; audio = []
    for r in run:
        segs += [[s_ + off, e_ + off] for s_, e_ in sorted(r['segs'])]; audio.append(decode(r['path'])); off += r['dur']
    x = np.concatenate(audio); segs.sort(); nspans += len(segs); k = 0; cur_end = 0.0
    while k < len(segs):
        a = max(cur_end, max(0.0, segs[k][0] - 0.3)); end = a + 30; k0 = k
        while k < len(segs) and segs[k][1] <= end: k += 1
        if k == k0: k += 1   # a span longer than the window: window holds its head, the rest is dropped from consumption
        cur_end = end
        cands_b.append(dict(r=run[min(len(run) - 1, int(a // 300))], t0=t(run[0]) + a, x=x[int(a * 16000):int(end * 16000)], n_spans=k - k0, span_s=30.0))
meta['B_runs'] = len(runs); meta['B_case_chunks'] = len(case); meta['B_spans'] = nspans; meta['B_windows_cut'] = len(cands_b)
kept = []; dropped = 0
for c in cands_b:
    tolerant_wav(c['x'], TMP); sa = regate(TMP)
    if sa < 2.0: dropped += 1; continue
    c['standalone'] = sa; kept.append(c)
os.path.exists(TMP) and os.remove(TMP)
meta['B_dropped_under_2s_standalone'] = dropped
meta['B_capped'] = len(kept) > CAP
if len(kept) > CAP: kept = sorted(sorted(kept, key=lambda c: -c['standalone'])[:CAP], key=lambda c: c['t0'])
kept.sort(key=lambda c: c['t0'])
with open(f'{K}/B-KEY-ADMIN-ONLY.tsv', 'w') as f:
    f.write('label\tchunk_id\tstart_ist\tn_spans\tstandalone_speech_s\tstarter\n')
    for i, c in enumerate(kept, 1):
        lab = f'B{i:03d}'; tolerant_wav(c['x'], f'{O}/wavs/{lab}.wav'); c['standalone'] = regate(f'{O}/wavs/{lab}.wav')
        f.write(f"{lab}\t{c['r']['id']}\t{ist(c['t0'])}\t{c['n_spans']}\t{c['standalone']}\t{'Y' if i <= 10 else ''}\n")
meta['B_n'] = len(kept); meta['B_min_standalone_speech_s'] = min(c['standalone'] for c in kept)
meta['case'] = dict(day=day, start_ist=ist(t(case[0])), end_ist=ist(t(case[-1]) + case[-1]['dur']))
json.dump(meta, open(f'{K}/draw_meta.json', 'w'), indent=1); os.chmod(f'{K}/draw_meta.json', 0o600)
print(json.dumps(meta, indent=1))
