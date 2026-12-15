#!/bin/bash
# Backfill in the brief's order (after the 7 Nov chain): OT3 6 Nov, OT2 29 Oct..6 Nov, then the Sep baseline (busiest days first).
# usage: backfill.sh        nice 10, sequential (one GPU model load per run).
cd "$(dirname "$0")"; export TQDM_DISABLE=1
PY=$HOME/eta-data/ot3-micq/venv/bin/python; LOG=$HOME/eta-data/ot3-micq/logs; mkdir -p $LOG
run() { nice -n 10 $PY micq_run.py "$@" > $LOG/backfill-${2:-x}-$1.log 2>&1; }
run 2026-11-06 --stream ot3
for d in 2026-10-30 2026-10-31 2026-11-02 2026-11-03 2026-11-04 2026-11-05 2026-11-06; do run $d --stream ot2; done
G=$HOME/eta-data/ot3-6mic/baseline-sep/gate/gate-decisions.jsonl
if [ -f $G ]; then
  for d in $($PY - <<'P'
import sys,os,collections,json
sys.path.insert(0, os.getcwd())
import micq_run as R
days=collections.Counter()
for l in open(R.gate_file("ot3-old")):
    r=json.loads(l)
    if r.get("room_id")=="room_jwyrr4dc" and r.get("segments") and r["started_at"]<"2026-10-06":
        days[R.ist_date(R.A.parse_utc(r["started_at"]))]+=r.get("speech_s",0)
print(" ".join(d for d,_ in days.most_common()))
P
); do run $d --stream ot3-old; done
fi
echo done > $LOG/backfill.done
