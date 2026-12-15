#!/bin/bash
# usage: run_chain.sh DAY [ROUTER_SEGS]  - OT3 then OT2 for one IST day, then the router sample + Sarvam correlation. nice 10, TQDM off.
DAY=$1; RS=${2:-40}
cd "$(dirname "$0")"; export TQDM_DISABLE=1
PY=$HOME/eta-data/ot3-micq/venv/bin/python; LOG=$HOME/eta-data/ot3-micq/logs; mkdir -p $LOG
nice -n 10 $PY micq_run.py $DAY --stream ot3 > $LOG/$DAY-ot3.log 2>&1
nice -n 10 $PY micq_run.py $DAY --stream ot2 > $LOG/$DAY-ot2.log 2>&1
nice -n 10 $PY micq_run.py $DAY --stream ot3 --router-segs $RS > $LOG/$DAY-router.log 2>&1
nice -n 10 $PY sarvam_corr.py $DAY > $LOG/$DAY-sarvam.log 2>&1
echo done > $LOG/$DAY.done
