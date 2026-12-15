#!/usr/bin/env bash
# lib/ot3-install-lib.sh behaviour with stubs (DRY_RUN=0): bt_powered under
# pipefail, bt_radio_ready soft/hard block, and orb3/ot3-nap-prep.sh adapter-off.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
cat >"$T/bin/bluetoothctl" <<'S'
#!/bin/sh
[ "$1" = power ] && echo "power $2" >>"$OT3_TEST_DIR/order.log"
if [ "$1" = show ]; then
  if [ ! -f "$OT3_TEST_DIR/off" ] || [ -f "$OT3_TEST_DIR/unblocked" ]; then echo "	Powered: yes"; else echo "	Powered: no"; fi
  # late output after the Powered line: a `grep -q` reader has already exited
  if [ -f "$OT3_TEST_DIR/slow" ]; then sleep 1; echo "	Discoverable: no"; echo "	Pairable: no"; fi
fi
exit 0
S
cat >"$T/bin/rfkill" <<'S'
#!/bin/sh
echo "rfkill $*" >>"$OT3_TEST_DIR/order.log"
if [ "$1" = unblock ]; then [ -f "$OT3_TEST_DIR/hard" ] || touch "$OT3_TEST_DIR/unblocked"; fi
if [ "$1" = list ]; then
  if [ -f "$OT3_TEST_DIR/hard" ]; then printf '0: hci0: Bluetooth\n\tSoft blocked: no\n\tHard blocked: yes\n'; fi
fi
exit 0
S
cat >"$T/bin/ip" <<'S'
#!/bin/sh
exit 0
S
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH" OT3_TEST_DIR="$T" OT3_POWER_WAIT_S=1
bad=0
lib() { bash -c "set -euo pipefail; . '$HERE/lib/ot3-install-lib.sh'; DRY_RUN=0; $1"; }

# F2: bt_powered must hold under pipefail even when bluetoothctl keeps writing
touch "$T/slow"
lib 'bt_powered' || { echo "FAIL bt_powered false under pipefail with late output"; bad=1; }
lib 'bt_radio_ready' >/dev/null 2>&1 || { echo "FAIL bt_radio_ready false under pipefail with late output"; bad=1; }
rm -f "$T/slow"

# F1: soft block -> rc 0, unblock before power on
: >"$T/order.log"; touch "$T/off"
lib 'bt_radio_ready' >"$T/o" 2>&1; rc=$?
[[ $rc -eq 0 ]] || { echo "FAIL soft block rc=$rc"; bad=1; }
u=$(grep -n '^rfkill unblock bluetooth' "$T/order.log" | head -1 | cut -d: -f1)
w=$(grep -n '^power on' "$T/order.log" | head -1 | cut -d: -f1)
[[ -n $u && -n $w && $u -lt $w ]] || { echo "FAIL lib: unblock not before power on ($u $w)"; bad=1; }
# F1: hard block -> non-zero, message names the adapter and the hard block
rm -f "$T/unblocked"; touch "$T/hard"
lib 'bt_radio_ready' >"$T/o" 2>&1; rc=$?
[[ $rc -ne 0 ]] || { echo "FAIL hard block rc=0"; bad=1; }
grep -q 'adapter not powered' "$T/o" || { echo "FAIL hard block lacks 'adapter not powered'"; bad=1; }
grep -q 'HARD block' "$T/o" || { echo "FAIL hard block lacks 'HARD block'"; bad=1; }
rm -f "$T/hard" "$T/unblocked"

# F4: nap-prep up, soft block: unblock before power on, rc 0, no adapter-off
rm -f "$T/unblocked"; : >"$T/order.log"; touch "$T/off"
"$HERE/orb3/ot3-nap-prep.sh" up >"$T/o" 2>"$T/e"; rc=$?
[[ $rc -eq 0 ]] || { echo "FAIL nap-prep soft rc=$rc"; bad=1; }
u=$(grep -n '^rfkill unblock bluetooth' "$T/order.log" | head -1 | cut -d: -f1)
w=$(grep -n '^power on' "$T/order.log" | head -1 | cut -d: -f1)
[[ -n $u && -n $w && $u -lt $w ]] || { echo "FAIL nap-prep: unblock not before power on ($u $w)"; bad=1; }
grep -q 'state adapter-off' "$T/e" && { echo "FAIL nap-prep soft: adapter-off reported"; bad=1; }
# F4: hard block: stderr "state adapter-off", rc 0
rm -f "$T/unblocked"; touch "$T/hard"
"$HERE/orb3/ot3-nap-prep.sh" up >"$T/o" 2>"$T/e"; rc=$?
[[ $rc -eq 0 ]] || { echo "FAIL nap-prep hard rc=$rc"; bad=1; }
grep -q 'state adapter-off' "$T/e" || { echo "FAIL nap-prep hard lacks 'state adapter-off'"; bad=1; }
((bad == 0)) && echo "lib test OK"
exit "$bad"
