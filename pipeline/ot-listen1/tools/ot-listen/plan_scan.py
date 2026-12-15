"""LISTEN-1 step 1: build the Part A sample (<=400 chunks, stratified day x hour) and the Part B scan set
(every ORB2 chunk 27-29 Oct IST). Writes scan_list.tsv (chunk_id, path, part_flags). Seed 20261030."""
import json, random, sys, collections
from datetime import datetime, timedelta
OUT = sys.argv[1]; EX = set(open(sys.argv[2]).read().split())
rnd = random.Random(20261030)
pool = []
for l in open('/home/eta/eta-data/tapes/manifest.jsonl'):
    r = json.loads(l)
    if r['room_id'] != 'room_mah3aspr' or r['source'] != 'primary' or r['duration_ms'] < 299000: continue
    t = datetime.fromisoformat(r['started_at'].replace('Z', '+00:00')) + timedelta(hours=5, minutes=30)
    r['day'] = t.strftime('%Y-%m-%d'); r['hour'] = t.hour; r['era'] = 'cmedia' if r['day'] >= '2026-10-27' else 'tonor'
    pool.append(r)
cand = [r for r in pool if '2026-10-22' <= r['day'] <= '2026-10-29' and 6 <= r['hour'] < 20 and r['id'] not in EX]
def strat(rows, n):
    cells = collections.defaultdict(list)
    for r in rows: cells[(r['day'], r['hour'])].append(r)
    for v in cells.values(): rnd.shuffle(v)
    keys = sorted(cells); out = []
    while len(out) < n and any(cells.values()):
        for k in keys:
            if cells[k] and len(out) < n: out.append(cells[k].pop())
    return out
A = strat([r for r in cand if r['era'] == 'cmedia'], 250) + strat([r for r in cand if r['era'] == 'tonor'], 150)
B = [r for r in pool if '2026-10-27' <= r['day'] <= '2026-10-29']
flags = {}
for r in A: flags.setdefault(r['id'], [r, set()])[1].add('A')
for r in B: flags.setdefault(r['id'], [r, set()])[1].add('B')
with open(OUT, 'w') as f:
    for cid, (r, fl) in sorted(flags.items()):
        f.write(f"{cid}\t/home/eta/eta-data/tapes/{r['path']}\t{''.join(sorted(fl))}\t{r['era']}\t{r['day']}\t{r['hour']}\t{r['started_at']}\n")
print(len(A), len(B), len(flags))
