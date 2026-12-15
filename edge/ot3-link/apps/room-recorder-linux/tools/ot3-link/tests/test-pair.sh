#!/usr/bin/env bash
# pair.sh against a stub bluetoothctl (no Bluetooth touched). Cases: ok with a
# type-2 confirm prompt auto-accepted, no agent, peer never seen, never paired.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
cat >"$T/bin/bluetoothctl" <<'S'
#!/bin/bash
D=$OT3_TEST_DIR; PEER=AA:BB:CC:DD:EE:01
if [[ $# -gt 0 ]]; then
  case $1 in
    show) echo "Controller 00:11:22:33:44:55 (public)"; if [[ ! -f $D/off || -f $D/unblocked ]]; then echo "	Powered: yes"; else echo "	Powered: no"; fi; exit 0 ;;
    power) echo "power $2" >>"$D/order.log"; exit 0 ;;
    trust) [[ -f $D/paired ]] && touch "$D/trusted"; exit 0 ;;
    info) [[ -f $D/paired ]] && echo "	Paired: yes"; [[ -f $D/trusted ]] && echo "	Trusted: yes"; exit 0 ;;
    devices) [[ -f $D/seen ]] && echo "Device $PEER peer"; exit 0 ;;
    *) exit 0 ;;
  esac
fi
while read -r line; do
  echo "$line" >>"$D/stdin.log"
  case $line in
    "agent NoInputNoOutput") [[ -f $D/noagent ]] && echo "Failed to register agent object" || echo "Agent registered" ;;
    default-agent) echo "Default agent request successful" ;;
    "scan on") [[ -f $D/nopeer ]] || { echo "[NEW] Device $PEER peer"; touch "$D/seen"; } ;;
    "pair "*) if [[ -f $D/nopair ]]; then :; else echo "[agent] Confirm passkey 123456 (yes/no):"; touch "$D/waitingyes"; fi ;;
    yes) [[ -f $D/waitingyes ]] && touch "$D/paired" ;;
    "trust "*) [[ -f $D/paired ]] && touch "$D/trusted" ;;
    quit) exit 0 ;;
  esac
done
S
cat >"$T/bin/systemctl" <<'S'
#!/bin/sh
echo "$*" >>"$OT3_TEST_DIR/sysctl.log"
case $1 in cat) exit 0 ;; start) [ -f "$OT3_TEST_DIR/failstart" ] && exit 1 ;; esac
exit 0
S
cat >"$T/bin/rfkill" <<'S'
#!/bin/sh
echo "rfkill $*" >>"$OT3_TEST_DIR/order.log"
case $1 in
  unblock) [ -f "$OT3_TEST_DIR/hard" ] || touch "$OT3_TEST_DIR/unblocked" ;;
  list) if [ -f "$OT3_TEST_DIR/hard" ]; then printf '0: hci0: Bluetooth\n\tSoft blocked: no\n\tHard blocked: yes\n'; else printf '0: hci0: Bluetooth\n\tSoft blocked: yes\n\tHard blocked: no\n'; fi ;;
esac
exit 0
S
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH" OT3_TEST_DIR="$T" OT3_PAIR_POLL=0.2 OT3_POWER_WAIT_S=2
P="$HERE/pair.sh"; M=AA:BB:CC:DD:EE:01
bad=0
ck() { [[ $1 == "$2" ]] || { echo "FAIL $3: got '$1' want '$2'"; bad=1; }; }
reset() { rm -f "$T"/{off,hard,unblocked,order.log,failstart,paired,trusted,seen,waitingyes,noagent,nopeer,nopair,stdin.log,sysctl.log}; "$@"; }

reset true; "$P" $M --initiate --window 10 >"$T/o1" 2>&1; ck $? 0 "initiate ok"
grep -q 'auto-accepted prompt 1' "$T/o1" || { echo "FAIL: type-2 confirm not auto-accepted"; bad=1; }
a=$(grep -n 'agent NoInputNoOutput' "$T/stdin.log" | head -1 | cut -d: -f1)
d=$(grep -n '^default-agent' "$T/stdin.log" | head -1 | cut -d: -f1)
s=$(grep -n '^scan on' "$T/stdin.log" | head -1 | cut -d: -f1)
p=$(grep -n '^pair ' "$T/stdin.log" | head -1 | cut -d: -f1)
[[ -n $a && -n $d && -n $s && -n $p && $a -lt $d && $d -lt $s && $s -lt $p ]] || { echo "FAIL: agent/default-agent/scan/pair order ($a $d $s $p)"; bad=1; }
grep -q '^start ot3-pan-connect' "$T/sysctl.log" || { echo "FAIL: units not started after bond"; bad=1; }

reset true; "$P" $M --window 10 >"$T/o2" 2>&1 & pp=$!
sleep 1.5; touch "$T/paired" "$T/waitingyes"; wait $pp; ck $? 0 "acceptor ok"

reset touch "$T/noagent"; "$P" $M --initiate --window 10 >"$T/o3" 2>&1; ck $? 1 "no agent fails"
grep -q 'agent not registered' "$T/o3" || { echo "FAIL: no-agent reason"; bad=1; }
reset touch "$T/nopeer"; "$P" $M --initiate --window 10 >"$T/o4" 2>&1; ck $? 1 "peer unseen fails"
grep -q 'not seen' "$T/o4" || { echo "FAIL: unseen reason"; bad=1; }
reset touch "$T/nopair"; "$P" $M --initiate --window 10 >"$T/o5" 2>&1; ck $? 1 "never paired fails"
grep -q 'not Paired' "$T/o5" || { echo "FAIL: unpaired reason"; bad=1; }
[[ ! -f $T/sysctl.log ]] || { echo "FAIL: units started without a bond"; bad=1; }
# finding 2: already paired+trusted still starts the units
reset touch "$T/paired" "$T/trusted"; "$P" $M --initiate --window 10 >"$T/o6" 2>&1; ck $? 0 "already bonded ok"
grep -q '^start ot3-pan-connect' "$T/sysctl.log" || { echo "FAIL: units not started on already-paired path"; bad=1; }
# finding 5: failed start after bonding -> warning + exit 3
reset touch "$T/paired" "$T/trusted" "$T/failstart"; "$P" $M --initiate --window 10 >"$T/o7" 2>&1; ck $? 3 "failed start exit 3"
grep -q 'WARNING' "$T/o7" || { echo "FAIL: no start-failure warning"; bad=1; }
# finding 4: session dies early -> no SIGPIPE death (rc 141); fails with a reason
cat >"$T/bin/bluetoothctl.die" <<'S'
#!/bin/bash
if [[ $# -gt 0 ]]; then case $1 in info) exit 0 ;; *) exit 0 ;; esac; fi
read -r line; exit 0
S
cp "$T/bin/bluetoothctl" "$T/bin/bluetoothctl.keep"; cp "$T/bin/bluetoothctl.die" "$T/bin/bluetoothctl"
reset true; "$P" $M --initiate --window 10 >"$T/o8" 2>&1; rc=$?
[[ $rc -ne 141 && $rc -ne 0 ]] || { echo "FAIL: early session death rc=$rc"; bad=1; }
grep -q 'FAILED' "$T/o8" || { echo "FAIL: no reason on early session death"; bad=1; }
cp "$T/bin/bluetoothctl.keep" "$T/bin/bluetoothctl"
# N1: soft-blocked adapter: rfkill unblock is called BEFORE power on, then pairing proceeds
reset touch "$T/off"; "$P" $M --initiate --window 10 >"$T/o9" 2>&1; ck $? 0 "soft-blocked adapter recovers"
u=$(grep -n '^rfkill unblock bluetooth' "$T/order.log" | head -1 | cut -d: -f1)
w=$(grep -n '^power on' "$T/order.log" | head -1 | cut -d: -f1)
[[ -n $u && -n $w && $u -lt $w ]] || { echo "FAIL: rfkill unblock not before power on ($u $w)"; bad=1; }
# N1: hard block: rc 1, reason, and no pairing window opened
reset touch "$T/off" "$T/hard"; "$P" $M --initiate --window 10 >"$T/o10" 2>&1; ck $? 1 "hard block fails"
grep -q 'adapter not powered' "$T/o10" || { echo "FAIL: hard-block reason"; bad=1; }
grep -q 'HARD block' "$T/o10" || { echo "FAIL: hard-block not named"; bad=1; }
[[ ! -f $T/stdin.log ]] || { echo "FAIL: window opened on a dead radio"; bad=1; }
# L1: paired but not trusted: trust succeeds, units started
reset touch "$T/paired"; "$P" $M --initiate --window 10 >"$T/o11" 2>&1; ck $? 0 "paired-not-trusted ok"
grep -q 'was paired; now trusted' "$T/o11" || { echo "FAIL: L1 path not taken"; bad=1; }
grep -q '^start ot3-pan-connect' "$T/sysctl.log" || { echo "FAIL: units not started on paired->trusted path"; bad=1; }
# L3: session timeout covers the whole window plus slack
grep -qF "timeout \$((WINDOW + 90))" "$HERE/pair.sh" || { echo "FAIL: session timeout not WINDOW+90"; bad=1; }
grep -q 'trap .. PIPE' "$HERE/pair.sh" || { echo "FAIL: PIPE trap missing"; bad=1; }
((bad == 0)) && echo "pair test OK"
exit "$bad"
