#!/bin/bash
# retry rsync of case files from orbox3:/var/tmp/ot3-case-20261109/ (wifi stalls; plain scp hangs). Usage: pull_case.sh [LOCAL_DIR]
D=${1:-$HOME/eta-data/ot3-live/case-20261109}
mkdir -p "$D"
for i in $(seq 1 200); do
  timeout 300 rsync -rq --partial --append-verify --timeout=30 orbox3:/var/tmp/ot3-case-20261109/ "$D"/ && { echo "ok $(date)"; exit 0; }
  echo "retry $i $(date)"; sleep 5
done
exit 1
