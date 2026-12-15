#!/bin/bash
# orb-orch 11 Nov 2026: every 5 min, read-only safety copy of live OT3 case data to t4 (ventilator HL7 capture, monitor HL7 logs, device on/off events).
# Nothing is written, restarted or deleted on the boxes. Append-only copies: only new bytes travel.
umask 077
D=$(TZ=Asia/Kolkata date +%F)
G=$HOME/eta-data/ot3-gold; mkdir -p $G/vent $G/monitor/$D $G/devwatch
S="ssh -o ConnectTimeout=10 -o BatchMode=yes"
ok=1
rsync -a --append-verify --timeout=120 -e "$S" orbox3:/var/tmp/wato-catch/ $G/vent/ || ok=0
# the monitor writes no day folder until it is switched on that day: that is not a failure
if $S pi "sudo -n test -d /var/lib/private/ot-vitals-hl7/$D"; then
  rsync -a --append-verify --timeout=240 -e "$S" --rsync-path="sudo -n rsync" pi:/var/lib/private/ot-vitals-hl7/$D/ $G/monitor/$D/ || ok=0
else
  $S pi true || ok=0
fi
for n in pi orbox3; do $S $n "sudo -n cat /var/lib/ot-device-watch/events.jsonl" > $G/devwatch/$n.events.jsonl.tmp 2>/dev/null && [ -s $G/devwatch/$n.events.jsonl.tmp ] && mv $G/devwatch/$n.events.jsonl.tmp $G/devwatch/$n.events.jsonl || { rm -f $G/devwatch/$n.events.jsonl.tmp; ok=0; }; done
echo "$(TZ=Asia/Kolkata date +%FT%T) ok=$ok vent=$(stat -c %s $G/vent/tcp1550.raw 2>/dev/null) mon=$(du -sb $G/monitor/$D | cut -f1)" >> $G/pull.log
