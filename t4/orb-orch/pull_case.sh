#!/bin/bash
# retry rsync of OT3 case files from orbox3 (wifi link stalls)
D=$HOME/eta-data/ot3-live/case-20261109
for i in $(seq 1 200); do
  timeout 300 rsync -rq --partial --append-verify --timeout=30 orbox3:/var/tmp/ot3-case-20261109/ $D/ && { echo "ok $(date)"; exit 0; }
  echo "retry $i $(date)"; sleep 5
done
