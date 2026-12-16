#!/bin/bash
L=$HOME/eta-data/orbox-staging/film/watch-film.log; say(){ echo "$(date '+%H:%M:%S') $*" >> "$L"; }
say "watch-film start pid $$"
# 1 wait for the 'film move' commit on demo/film, then start the Handover film lane from it
for i in $(seq 1 240); do
  M=$(cd ~/wt/demo-film && git log --format='%h %s' a845dd1..HEAD | grep -i ' film move' | tail -1 | awk '{print $1}')
  [ -n "$M" ] && break; sleep 30; done
[ -n "$M" ] || { say "STOP no film move commit"; exit 1; }
say "film move commit $M"
cd ~/wt/or-box-demo && git worktree add -q -b demo/film-ho ~/wt/demo-film-ho "$M" || { say "STOP worktree film-ho"; exit 1; }
cd ~/wt/demo-film-ho && ln -s /home/eta/wt/demo-ui-vent/node_modules node_modules && mkdir -p .bc && cp ~/eta-data/orbox-staging/film/BRIEF-film-handover.md .bc/
POOL=bedrock FOREST_GUARD_OK=1 nohup ~/oc/bc/lane.sh demo-film-handover sonnet ~/wt/demo-film-ho "Read .bc/BRIEF-film-handover.md and execute it exactly, now, without asking. Report the model that served you." > /tmp/lane-demo-film-handover.log 2>&1 &
sleep 30; say "handover film lane: $(tail -1 /tmp/lane-demo-film-handover.log)"
say "watch-film end of part 1"
