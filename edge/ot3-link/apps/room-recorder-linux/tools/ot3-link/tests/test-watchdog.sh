#!/usr/bin/env bash
# Exercise ot3-pan-watchdog.sh with stub ping/systemctl: 3 misses -> restart
# connect; 3 failed restarts -> restart bluetooth; a good ping resets.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
cat >"$T/bin/ping" <<'S'
#!/bin/sh
[ -f "$OT3_TEST_DIR/pingok" ]
S
cat >"$T/bin/systemctl" <<'S'
#!/bin/sh
if [ "$1" = is-active ]; then cat "$OT3_TEST_DIR/active" 2>/dev/null || echo active; exit 0; fi
echo "$*" >>"$OT3_TEST_DIR/calls"
S
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH" OT3_TEST_DIR="$T" OT3_STATE_DIR="$T/state"
W="$HERE/pi/ot3-pan-watchdog.sh"
bad=0
expect() { # expect DESC WANT_CALLS
  local got
  got=$(tr '\n' ';' <"$T/calls" 2>/dev/null)
  [[ $got == "$2" ]] || { echo "FAIL $1: calls='$got' want '$2'"; bad=1; }
  : >"$T/calls"
}
: >"$T/calls"
for _ in 1 2; do "$W" >/dev/null; done
expect "2 misses: no action" ""
"$W" >/dev/null
expect "3rd miss: restart connect" "restart ot3-pan-connect.service;"
for _ in 1 2 3 4 5 6; do "$W" >/dev/null; done
expect "2nd+3rd cycle: connect, then bluetooth+connect" "restart ot3-pan-connect.service;restart bluetooth.service;restart ot3-pan-connect.service;"
# a further full cycle inside 30 min: bluetooth restart suppressed, connect still restarted
for _ in 1 2 3 4 5 6 7 8 9; do "$W" >/dev/null; done
expect "bt restart capped at 1/30min" "restart ot3-pan-connect.service;restart ot3-pan-connect.service;restart ot3-pan-connect.service;"
echo activating >"$T/active"
for _ in 1 2 3; do "$W" >/dev/null; done
expect "activating unit is not restarted" ""
rm "$T/active"
touch "$T/pingok"
"$W" >/dev/null
rm "$T/pingok"
for _ in 1 2; do "$W" >/dev/null; done
expect "good ping resets the counter" ""
((bad == 0)) && echo "watchdog test OK"
exit "$bad"
