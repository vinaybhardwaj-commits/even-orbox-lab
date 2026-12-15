#!/usr/bin/env bash
# ot3-pan-connect.sh with stubs: unpaired -> quiet exit, state=unpaired, no
# dbus call; --check-paired gives ExecCondition semantics; paired -> helper runs.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/sys"
cat >"$T/bin/bluetoothctl" <<'S'
#!/bin/sh
[ "$1" = power ] && echo "power $2" >>"$OT3_TEST_DIR/order.log"
if [ "$1" = show ] && [ ! -f "$OT3_TEST_DIR/noctrl" ]; then
  if [ ! -f "$OT3_TEST_DIR/off" ] || [ -f "$OT3_TEST_DIR/unblocked" ]; then echo "	Powered: yes"; else echo "	Powered: no"; fi
fi
[ "$1" = info ] && [ -f "$OT3_TEST_DIR/paired" ] && echo "	Paired: yes"
if [ "$1" = show ]; then
  echo x >>"$OT3_TEST_DIR/show.count"
  # controller appears on the 3rd probe when "late" exists
  if [ -f "$OT3_TEST_DIR/late" ]; then [ "$(wc -l <"$OT3_TEST_DIR/show.count")" -ge 3 ] && echo "Controller 00:11:22:33:44:55 (public)"
  elif [ ! -f "$OT3_TEST_DIR/noctrl" ]; then echo "Controller 00:11:22:33:44:55 (public)"; fi
fi
exit 0
S
cat >"$T/dbus" <<'S'
#!/bin/sh
echo "called $*" >>"$OT3_TEST_DIR/dbus.log"
exit 1
S
cat >"$T/bin/rfkill" <<'S'
#!/bin/sh
echo "rfkill $*" >>"$OT3_TEST_DIR/order.log"
[ "$1" = unblock ] && { [ -f "$OT3_TEST_DIR/hard" ] || touch "$OT3_TEST_DIR/unblocked"; }
exit 0
S
chmod +x "$T/bin/rfkill" "$T/bin/bluetoothctl" "$T/dbus"
printf 'NAP_MAC=AA:BB:CC:DD:EE:FF\n' >"$T/pan.conf"
export PATH="$T/bin:$PATH" OT3_TEST_DIR="$T" OT3_PAN_CONF="$T/pan.conf" OT3_STATE_DIR="$T/state" OT3_PAN_DBUS="$T/dbus" OT3_CTRL_WAIT_S=0 OT3_POWER_WAIT_S=1
C="$HERE/pi/ot3-pan-connect.sh"
bad=0
"$C" >"$T/o" 2>&1; rc=$?
[[ $rc -eq 0 ]] || { echo "FAIL unpaired rc=$rc"; bad=1; }
grep -q '"state":"unpaired"' "$T/state/connect-state.json" || { echo "FAIL state file"; bad=1; }
[[ ! -f $T/dbus.log ]] || { echo "FAIL dbus called while unpaired"; bad=1; }
if "$C" --check-paired >/dev/null 2>&1; then echo "FAIL check-paired"; bad=1; fi
touch "$T/paired"
if ! "$C" --check-paired >/dev/null 2>&1; then echo "FAIL check-paired"; bad=1; fi
"$C" >"$T/o" 2>&1; rc=$?
[[ $rc -eq 1 ]] || { echo "FAIL paired, helper exits 1 => rc 1 (got $rc)"; bad=1; }
grep -q 'called connect AA:BB:CC:DD:EE:FF' "$T/dbus.log" || { echo "FAIL helper not invoked"; bad=1; }
# finding 1: controller attaches late -> --check-paired waits, then sees the bond
rm -f "$T/show.count"; touch "$T/late"
if ! OT3_CTRL_WAIT_S=10 "$C" --check-paired >/dev/null 2>&1; then echo "FAIL check-paired did not wait for a late controller"; bad=1; fi
[[ $(wc -l <"$T/show.count") -ge 3 ]] || { echo "FAIL controller wait did not poll"; bad=1; }
rm -f "$T/late"
# N1: soft-blocked adapter: rfkill unblock runs before power on, then the helper is called
rm -f "$T/dbus.log" "$T/order.log"; touch "$T/off"
"$C" >"$T/o" 2>&1
u=$(grep -n '^rfkill unblock bluetooth' "$T/order.log" | head -1 | cut -d: -f1)
w=$(grep -n '^power on' "$T/order.log" | head -1 | cut -d: -f1)
[[ -n $u && -n $w && $u -lt $w ]] || { echo "FAIL: rfkill unblock not before power on ($u $w)"; bad=1; }
grep -q 'called connect' "$T/dbus.log" || { echo "FAIL: helper not called after unblock"; bad=1; }
# N1: hard block: state adapter-off, helper NOT called, rc 1
rm -f "$T/dbus.log" "$T/unblocked"; touch "$T/hard"
"$C" >"$T/o" 2>&1; rc=$?
[[ $rc -eq 1 ]] || { echo "FAIL hard block rc=$rc"; bad=1; }
grep -q '"state":"adapter-off"' "$T/state/connect-state.json" || { echo "FAIL: state adapter-off"; bad=1; }
[[ ! -f $T/dbus.log ]] || { echo "FAIL: helper called with adapter off"; bad=1; }
rm -f "$T/off" "$T/hard" "$T/unblocked"
grep -q 'After=.*hciuart.service' "$HERE/pi/ot3-pan-connect.service" || { echo "FAIL After=hciuart.service"; bad=1; }
((bad == 0)) && echo "connect test OK"
exit "$bad"
