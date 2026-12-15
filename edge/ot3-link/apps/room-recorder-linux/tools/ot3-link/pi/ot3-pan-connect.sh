#!/usr/bin/env bash
# ot3-pan-connect.sh: connect to the ORB3 NAP (PANU) and address bnep0.
# Stays in the foreground while connected; exits non-zero on loss so systemd
# (Restart=always RestartSec=10) reconnects. Config: /etc/ot3-link/pan.conf
set -u
CONF=${OT3_PAN_CONF:-/etc/ot3-link/pan.conf}
STATE=${OT3_STATE_DIR:-/var/lib/ot3-link}/connect-state.json
LOCAL_ADDR=10.77.0.2/30
IFACE=bnep0
IFFILE=""
WAIT_IFACE_S=30

NAP_MAC=""
# shellcheck source=/dev/null
[[ -r $CONF ]] && . "$CONF"
if [[ ! $NAP_MAC =~ ^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$ ]]; then
  echo "ot3-pan-connect: NAP_MAC missing or invalid in $CONF" >&2
  exit 78 # EX_CONFIG
fi

state() { # state NAME: journal line + health file
  echo "ot3-pan-connect: state=$1 nap=$NAP_MAC"
  mkdir -p "$(dirname "$STATE")" 2>/dev/null || true
  printf '{"state":"%s","ts_epoch":%s,"nap":"%s"}\n' "$1" "$(date +%s)" "$NAP_MAC" >"$STATE.tmp" 2>/dev/null &&
    mv -f "$STATE.tmp" "$STATE" 2>/dev/null || true
}

disable_power_save() { # best effort; the chip is shared with WiFi
  command -v hciconfig >/dev/null && hciconfig hci0 lp none 2>/dev/null || true
  if command -v iw >/dev/null; then
    for w in /sys/class/net/wl*; do
      [[ -e $w ]] && iw dev "$(basename "$w")" set power_save off 2>/dev/null || true
    done
  fi
}

BTPID=""
# shellcheck disable=SC2329  # invoked via trap
cleanup() {
  if [[ -n $BTPID ]] && kill -0 "$BTPID" 2>/dev/null; then
    kill -INT "$BTPID" 2>/dev/null
    sleep 1
    kill -TERM "$BTPID" 2>/dev/null || true
  fi
  rm -f "${IFFILE:-}"
  ip addr flush dev "$IFACE" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 0' TERM INT

# Bond check: with no bond bluetoothd has no agent to ask, so do nothing quietly.
paired() { timeout 10 bluetoothctl info "$NAP_MAC" 2>/dev/null | grep -q '^[[:space:]]*Paired: yes'; }
# At boot the UART controller can attach after bluetooth.service: wait for one
# before judging the bond, else the unit is skipped and nothing restarts it.
wait_controller() {
  local i
  for ((i = 0; i < ${OT3_CTRL_WAIT_S:-30}; i++)); do
    timeout 10 bluetoothctl show 2>/dev/null | grep -q '^Controller' && return 0
    sleep 1
  done
  timeout 10 bluetoothctl show 2>/dev/null | grep -q '^Controller'
}
if [[ ${1:-} == --check-paired ]]; then # ExecCondition: exit 1 = unit skipped, not failed
  wait_controller || echo "ot3-pan-connect: no bluetooth controller after ${OT3_CTRL_WAIT_S:-30}s" >&2
  if paired; then exit 0; fi
  state unpaired
  exit 1
fi
if ! paired; then
  state unpaired
  echo "ot3-pan-connect: $NAP_MAC not paired; run pair.sh first" >&2
  exit 0
fi

state connecting
disable_power_save
if command -v rfkill >/dev/null 2>&1; then rfkill unblock bluetooth 2>/dev/null || true; fi
timeout 10 bluetoothctl power on >/dev/null 2>&1 || true
for ((i = 0; i < ${OT3_POWER_WAIT_S:-10}; i++)); do
  timeout 10 bluetoothctl show 2>/dev/null | grep -q '^[[:space:]]*Powered: yes' && break
  sleep 1
done
if ! timeout 10 bluetoothctl show 2>/dev/null | grep -q '^[[:space:]]*Powered: yes'; then
  state adapter-off
  echo "ot3-pan-connect: adapter not powered after rfkill unblock + power on (rfkill list bluetooth; a hard block needs the hardware switch/BIOS)" >&2
  exit 1
fi
timeout 10 bluetoothctl disconnect "$NAP_MAC" >/dev/null 2>&1 || true

# bt-network -c segfaults on the Pi (bluez-tools 2.0~20170911): use D-Bus Network1.
IFFILE=$(mktemp)
"${OT3_PAN_DBUS:-/usr/local/lib/ot3-link/ot3_pan_dbus.py}" connect "$NAP_MAC" --iface-file "$IFFILE" &
BTPID=$!

for ((i = 0; i < WAIT_IFACE_S; i++)); do
  [[ -s $IFFILE ]] && IFACE=$(<"$IFFILE")
  [[ -d /sys/class/net/$IFACE ]] && break
  kill -0 "$BTPID" 2>/dev/null || { state failed; echo "ot3_pan_dbus exited before $IFACE appeared" >&2; exit 1; }
  sleep 1
done
if [[ ! -d /sys/class/net/$IFACE ]]; then
  state failed
  echo "$IFACE did not appear within ${WAIT_IFACE_S}s" >&2
  exit 1
fi

if ! { ip addr replace "$LOCAL_ADDR" dev "$IFACE" && ip link set "$IFACE" up; }; then
  state failed
  exit 1
fi
state connected

wait "$BTPID"
rc=$?
state disconnected
echo "ot3-pan-connect: ot3_pan_dbus exited rc=$rc" >&2
exit 1
