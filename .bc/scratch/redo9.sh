#!/bin/bash
# usage: redo9.sh  (rebuild, fresh notes9 from notes8.orig minus track-a, restart on 43144; stops only the server on 43144 started here, by PID)
cd /home/eta/wt/demo-v2p1
P=$(ss -ltnp 2>/dev/null | grep ':43144 ' | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1)
[ -n "$P" ] && kill $P && sleep 1
npx next build --webpack > .bc/scratch/build9.log 2>&1 || { tail -20 .bc/scratch/build9.log; exit 1; }
rm -rf .bc/scratch/notes9; cp -a .bc/scratch/notes8.orig .bc/scratch/notes9; rm -f .bc/scratch/notes9/track-a-*.json
(setsid bash .bc/scratch/start.sh notes9 > .bc/scratch/server9.log 2>&1 &)
sleep 6
ss -ltnp 2>/dev/null | grep ':43144 ' | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1 | tee .bc/scratch/server9.pid
