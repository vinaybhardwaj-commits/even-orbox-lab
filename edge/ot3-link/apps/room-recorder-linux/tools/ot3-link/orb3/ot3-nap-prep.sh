#!/usr/bin/env bash
# ot3-nap-prep.sh up|down : create/remove the pan0 bridge for the Bluetooth NAP.
# pan0 carries only 10.77.0.1/30. No routing, NAT or sysctl is touched.
set -u
BR=pan0
ADDR=10.77.0.1/30
case ${1:-} in
  up)
    ip link show "$BR" >/dev/null 2>&1 || ip link add name "$BR" type bridge || exit 1
    ip link set "$BR" type bridge stp_state 0 forward_delay 0
    ip addr replace "$ADDR" dev "$BR" || exit 1
    ip link set "$BR" up || exit 1
    # Discoverable/pairable stay OFF outside a pair.sh window.
    if command -v rfkill >/dev/null 2>&1; then rfkill unblock bluetooth 2>/dev/null || true; fi
    timeout 10 bluetoothctl power on >/dev/null 2>&1 || true
    for ((i = 0; i < ${OT3_POWER_WAIT_S:-10}; i++)); do
      timeout 10 bluetoothctl show 2>/dev/null | grep -q '^[[:space:]]*Powered: yes' && break
      sleep 1
    done
    if ! timeout 10 bluetoothctl show 2>/dev/null | grep -q '^[[:space:]]*Powered: yes'; then
      echo "ot3-nap-prep: state adapter-off (not powered after rfkill unblock + power on; a hard block needs the hardware switch/BIOS)" >&2
    fi
    timeout 10 bluetoothctl discoverable off >/dev/null 2>&1 || true
    timeout 10 bluetoothctl pairable off >/dev/null 2>&1 || true
    echo "ot3-nap-prep: $BR up with $ADDR"
    ;;
  down)
    ip link del "$BR" 2>/dev/null || true
    echo "ot3-nap-prep: $BR removed"
    ;;
  *) echo "usage: $0 up|down" >&2; exit 2 ;;
esac
