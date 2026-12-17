#!/usr/bin/env python3
"""Model yes/no on (a) every second still of the open tapes (one per 2 min), (b) every tower still the code test rejected.
Run with the venv python from the work folder. Resumable: work/model_answers.jsonl. Spend cap 4 USD for this pass."""
import json, os, sys, glob, base64, subprocess, threading, time
from concurrent.futures import ThreadPoolExecutor
ROOT = os.getcwd(); WORK = ROOT + '/work'; ST = WORK + '/dense'; AN = WORK + '/model_answers.jsonl'
sys.path.insert(0, ROOT + '/scripts')
import referee
inv = {c['case']: c for c in json.load(open('out/inventory.json'))['cases']}
T = []
for p in sorted(glob.glob(WORK + '/dense_files/*.json')):
    r = json.load(open(p)); op = inv[r['case']]['film'] == 'open'
    for i, s in enumerate(r['stills']):
        if (op and i % 2 == 0) or (not op and s['in_body'] is False): T.append(s['jpg'])
done = set(json.loads(l)['jpg'] for l in open(AN)) if os.path.exists(AN) else set()
todo = [j for j in T if j not in done]; lock = threading.Lock(); usd = [0.0]; stop = [False]
print(len(T), 'targets', len(todo), 'to do', flush=True)
def one(j):
    if stop[0]: return
    s = {'rid': None}
    req = {'model_id': referee.MODEL, 'region': 'ap-south-1', 'profile': 'bedrock', 'system': referee.SYS, 'max_tokens': 20, 'temperature': 0,
           'content': [{'image_b64': base64.b64encode(open('%s/%s' % (ST, j), 'rb').read()).decode(), 'format': 'jpeg'}, {'text': referee.Q}]}
    for att in range(4):
        p = subprocess.run([sys.executable, ROOT + '/scripts/bedrock_converse.py'], input=json.dumps(req), capture_output=True, text=True, timeout=300)
        try: x = json.loads(p.stdout)
        except Exception: time.sleep(3); continue
        if x.get('ok'):
            t = x['text'].strip().lower(); u = x.get('usage', {})
            a = 'yes' if t.startswith('yes') else 'no' if t.startswith('no') else 'unclear'
            with lock:
                usd[0] += u.get('inputTokens', 0) * referee.PI + u.get('outputTokens', 0) * referee.PO
                open(AN, 'a').write(json.dumps({'jpg': j, 'answer': a, 'tin': u.get('inputTokens', 0), 'tout': u.get('outputTokens', 0)}) + '\n')
                if usd[0] > 4: stop[0] = True
            return
        time.sleep(5 * (att + 1))   # back off on throttling
with ThreadPoolExecutor(8) as ex: list(ex.map(one, todo))
print('done, spend this run', round(usd[0], 4), flush=True)
