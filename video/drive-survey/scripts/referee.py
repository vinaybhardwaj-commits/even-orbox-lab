#!/usr/bin/env python3
"""Referee the code in-body test with Qwen3-VL (one yes/no per still). Run from the work folder with the venv python (boto3):
  ~/.venvs/captions-qwen/bin/python scripts/referee.py select|ask
select: 30 in-body + 30 not-in-body stills from tower film, 20 + 20 from open tapes (random, seed fixed, max 2 per case); copies stills.
ask: asks the model, writes out/inbody/referee/answers.jsonl and spend.json."""
import json, os, sys, glob, random, shutil, subprocess, base64, threading
from concurrent.futures import ThreadPoolExecutor
ROOT = os.getcwd(); OUT = ROOT + '/out'; WORK = ROOT + '/work'; RD = OUT + '/inbody/referee'; ST = WORK + '/dense'
os.makedirs(RD, exist_ok=True)
MODEL = 'qwen.qwen3-vl-235b-a22b'; PI = 0.62 / 1e6; PO = 3.13 / 1e6
Q = 'Does this picture show the operative field: inside the body through a scope, or an open wound under the light? Answer with one word: yes or no.'
SYS = 'You look at one still from a hospital operating-theatre video. Answer with the single word yes or no.'
def load():
    inv = {c['case']: c for c in json.load(open(OUT + '/inventory.json'))['cases']}
    S = []
    for p in glob.glob(WORK + '/dense_files/*.json'):
        r = json.load(open(p))
        for s in r['stills']:
            if s['in_body'] is None: continue
            S.append(dict(case=r['case'], file=r['id'], name=r['name'], t_s=s['t_s'], in_body=s['in_body'], jpg=s['jpg'], film=inv[r['case']]['film']))
    return S
def select():
    S = sorted(load(), key=lambda s: (s['case'], s['file'], s['t_s'])); rnd = random.Random(20261117)
    chosen = []
    def pick(pool, n):
        rnd.shuffle(pool); per = {}; out = []
        for s in pool:
            if per.get(s['case'], 0) >= 2: continue
            per[s['case']] = per.get(s['case'], 0) + 1; out.append(s)
            if len(out) == n: break
        return out
    for film, n in (('lap', 30), ('open', 20)):
        for v in (True, False): chosen += [dict(x, group='tower' if film == 'lap' else 'open') for x in pick([s for s in S if s['film'] == film and s['in_body'] == v], n)]
    for k, s in enumerate(chosen):
        s['rid'] = 'R%03d' % k; shutil.copy('%s/%s' % (ST, s['jpg']), '%s/%s.jpg' % (RD, s['rid']))
    open(RD + '/selected.jsonl', 'w').write('\n'.join(json.dumps(s) for s in chosen) + '\n')
    import collections; print(collections.Counter((s['group'], s['in_body']) for s in chosen))
lock = threading.Lock(); sp = RD + '/spend.json'
def ask1(s):
    req = {'model_id': MODEL, 'region': 'ap-south-1', 'profile': 'bedrock', 'system': SYS, 'max_tokens': 20, 'temperature': 0,
           'content': [{'image_b64': base64.b64encode(open('%s/%s.jpg' % (RD, s['rid']), 'rb').read()).decode(), 'format': 'jpeg'}, {'text': Q}]}
    for _ in range(3):
        p = subprocess.run([sys.executable, ROOT + '/scripts/bedrock_converse.py'], input=json.dumps(req), capture_output=True, text=True, timeout=300)
        try: j = json.loads(p.stdout)
        except Exception: continue
        if j.get('ok'):
            t = j['text'].strip().lower(); u = j.get('usage', {})
            return dict(s, answer='yes' if t.startswith('yes') else 'no' if t.startswith('no') else 'unclear:' + t[:30], tin=u.get('inputTokens', 0), tout=u.get('outputTokens', 0))
    return dict(s, answer='error', tin=0, tout=0)
def ask():
    S = [json.loads(l) for l in open(RD + '/selected.jsonl')]
    done = {}
    if os.path.exists(RD + '/answers.jsonl'): done = {json.loads(l)['rid']: 1 for l in open(RD + '/answers.jsonl')}
    todo = [s for s in S if s['rid'] not in done]
    with ThreadPoolExecutor(8) as ex:
        for r in ex.map(ask1, todo):
            with lock: open(RD + '/answers.jsonl', 'a').write(json.dumps(r) + '\n')
    A = [json.loads(l) for l in open(RD + '/answers.jsonl')]
    usd = sum(a['tin'] * PI + a['tout'] * PO for a in A); json.dump({'calls': len(A), 'usd': round(usd, 4)}, open(sp, 'w'))
    tab = {}
    for g in ('tower', 'open'):
        t = {(c, m): 0 for c in (True, False) for m in ('yes', 'no', 'other')}
        for a in A:
            if a['group'] == g: t[(a['in_body'], a['answer'] if a['answer'] in ('yes', 'no') else 'other')] += 1
        n = sum(t.values()); ag = (t[(True, 'yes')] + t[(False, 'no')]) / n if n else 0
        print(g, 'code in-body & model yes %d | code in-body & model no %d | code not & model yes %d | code not & model no %d | other %d | agreement %.0f%%' % (t[(True, 'yes')], t[(True, 'no')], t[(False, 'yes')], t[(False, 'no')], t[(True, 'other')] + t[(False, 'other')], 100 * ag))
    print('spend', usd)
if __name__ == '__main__': {'select': select, 'ask': ask}[sys.argv[1]]()
