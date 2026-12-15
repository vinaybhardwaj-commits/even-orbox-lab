#!/usr/bin/env bash
# pair.sh PEER_MAC [--window SECS] [--initiate] [--force] [--dry-run]
# Open a time-boxed pairing window, pair+trust PEER_MAC with a just-works
# agent (NoInputNoOutput, no PIN), then close discoverability. Idempotent:
# if the peer is already paired and trusted it only re-asserts trust and exits.
#   --window N   seconds discoverable/pairable (default 120)
#   --initiate   this side sends the pair request (run on the Pi); the other
#                side just waits discoverable. Without it we only accept.
#   --force      re-pair even if already paired (removes the old bond first)
set -u
WINDOW=120
INITIATE=0
FORCE=0
DRY=0
MAC=""
while (($#)); do
  case $1 in
    --window) WINDOW=${2:-}; shift ;;
    --initiate) INITIATE=1 ;;
    --force) FORCE=1 ;;
    --dry-run) DRY=1 ;;
    -h | --help) sed -n '2,11p' "$0"; exit 0 ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) MAC=$1 ;;
  esac
  shift
done
[[ $MAC =~ ^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$ ]] || { echo "usage: $0 PEER_MAC [options]" >&2; exit 2; }
if [[ ! $WINDOW =~ ^[0-9]+$ ]] || ((WINDOW < 10 || WINDOW > 900)); then
  echo "--window must be 10..900" >&2
  exit 2
fi
MAC=${MAC^^}

say() { printf '[pair] %s\n' "$*"; }
if ((DRY)); then
  say "dry-run: would rfkill unblock bluetooth, power on and require Powered: yes, register NoInputNoOutput default-agent, pairable on, discoverable on for ${WINDOW}s"
  if ((INITIATE)); then
    say "dry-run: would scan and 'pair $MAC' then 'trust $MAC'"
  else
    say "dry-run: would wait for $MAC to pair us, then 'trust $MAC'"
  fi
  say "dry-run: would set discoverable off, pairable off"
  exit 0
fi
command -v bluetoothctl >/dev/null || { echo "bluetoothctl not installed" >&2; exit 1; }

bt() { timeout 10 bluetoothctl "$@"; }
# Pi: once a bond exists, start the link units (installed enabled-only).
# Returns 3 if systemctl start failed.
start_units() {
  if command -v systemctl >/dev/null && systemctl cat ot3-pan-connect.service >/dev/null 2>&1; then
    if systemctl start ot3-pan-connect.service ot3-pan-watchdog.timer >/dev/null 2>&1; then
      say "step start: ot3-pan-connect + watchdog started"
    else
      say "WARNING: bonded but 'systemctl start ot3-pan-connect.service ot3-pan-watchdog.timer' failed" >&2
      return 3
    fi
  fi
  return 0
}
is_yes() { bt info "$MAC" 2>/dev/null | grep -q "^[[:space:]]*$1: yes"; }

# shellcheck disable=SC2329  # invoked via trap
close_window() {
  bt discoverable off >/dev/null 2>&1
  bt pairable off >/dev/null 2>&1
  say "window closed (discoverable off, pairable off)"
}
trap close_window EXIT

# rfkill-unblock and require Powered: yes before any window opens.
bt_powered() { bt show 2>/dev/null | grep -q '^[[:space:]]*Powered: yes'; }
radio_ready() {
  local i rl why
  if command -v rfkill >/dev/null 2>&1; then rfkill unblock bluetooth 2>/dev/null; fi
  bt power on >/dev/null 2>&1
  for ((i = 0; i < ${OT3_POWER_WAIT_S:-10}; i++)); do
    bt_powered && return 0
    sleep 1
  done
  bt_powered && return 0
  rl=$(rfkill list bluetooth 2>&1 | tr '\n' ' ')
  if [[ $rl == *"Hard blocked: yes"* ]]; then why="HARD block: needs the hardware switch or BIOS setting"
  elif [[ $rl == *"Soft blocked: yes"* ]]; then why="soft block persists after 'rfkill unblock bluetooth'"
  else why="no block reported; controller missing or bluetoothd not running?"; fi
  say "FAILED: adapter not powered (rfkill: ${rl:-unavailable}) - $why" >&2
  exit 1
}
radio_ready

if ((FORCE)); then bt remove "$MAC" >/dev/null 2>&1; fi

if is_yes Paired && is_yes Trusted; then
  say "$MAC already paired and trusted: nothing to pair"
  start_units
  exit $?
fi
if is_yes Paired; then
  bt trust "$MAC" >/dev/null 2>&1
  is_yes Trusted && { say "$MAC was paired; now trusted"; start_units; exit $?; }
fi

say "opening ${WINDOW}s window (NoInputNoOutput agent)"
# One bluetoothctl session keeps the agent alive for the whole window. Its
# stdin is a FIFO we write to; its output goes to a log we watch, so confirm /
# authorize prompts (JustWorks "request type 2") are auto-answered "yes".
POLL=${OT3_PAIR_POLL:-1}
WD=$(mktemp -d)
LOG=$WD/session.log
mkfifo "$WD/in"
timeout $((WINDOW + 90)) bluetoothctl <"$WD/in" >"$LOG" 2>&1 &
SPID=$!
exec 3>"$WD/in"
# shellcheck disable=SC2329  # invoked via trap
end_session() {
  { echo "scan off" >&3; echo "quit" >&3; } 2>/dev/null
  exec 3>&- 2>/dev/null
  sleep 0.3
  kill "$SPID" 2>/dev/null
  rm -rf "$WD"
}
trap 'end_session; close_window' EXIT
trap '' PIPE
send() { kill -0 "$SPID" 2>/dev/null || return 1; echo "$*" >&3 2>/dev/null; }
fail() { say "FAILED: $*" >&2; exit 1; }
waitlog() { # waitlog REGEX SECS : poll the session log
  local end=$((SECONDS + $2))
  while ((SECONDS <= end)); do
    grep -Eq "$1" "$LOG" && return 0
    sleep "$POLL"
  done
  return 1
}

send "power on"
send "agent NoInputNoOutput"
waitlog 'Agent registered|Agent is already registered' 10 || fail "agent not registered (see: bluetoothctl agent NoInputNoOutput)"
say "step agent: registered NoInputNoOutput"
send "default-agent"
waitlog 'Default agent request successful' 10 || fail "default-agent request failed"
say "step default-agent: ok"
send "discoverable-timeout $WINDOW"
send "pairable-timeout $WINDOW"
send "pairable on"
send "discoverable on"
say "step window: pairable+discoverable on"

answered=0
answer_prompts() { # auto-accept confirm/authorize prompts (type 2 and service auth)
  local n
  n=$(grep -Ec 'Confirm passkey|Request confirmation|Request authorization|Authorize service|\(yes/no\)' "$LOG")
  while ((answered < n)); do
    send "yes"
    answered=$((answered + 1))
    say "step confirm: auto-accepted prompt $answered"
  done
}

DEADLINE=$((SECONDS + WINDOW))
if ((INITIATE)); then
  send "scan on"
  seen=0
  while ((SECONDS < DEADLINE)); do
    answer_prompts
    if grep -qi "Device $MAC" "$LOG" || bt devices 2>/dev/null | grep -qi "$MAC"; then seen=1; break; fi
    sleep "$POLL"
  done
  ((seen)) || fail "peer $MAC not seen while scanning ${WINDOW}s (is the other side's window open?)"
  say "step scan: saw $MAC"
  send "scan off"
  last=-100
  while ((SECONDS < DEADLINE)); do
    answer_prompts
    if is_yes Paired; then break; fi
    if ((SECONDS - last >= 15)); then send "pair $MAC"; last=$SECONDS; say "step pair: requested"; fi
    sleep "$POLL"
  done
else
  while ((SECONDS < DEADLINE)); do
    answer_prompts
    if is_yes Paired; then break; fi
    sleep "$POLL"
  done
fi
is_yes Paired || fail "$MAC not Paired within ${WINDOW}s"
say "step pair: Paired: yes"
send "trust $MAC"
for _ in 1 2 3 4 5; do
  answer_prompts
  is_yes Trusted && break
  sleep "$POLL"
done
is_yes Trusted || bt trust "$MAC" >/dev/null 2>&1
is_yes Trusted || fail "$MAC paired but Trusted != yes"
say "step trust: Trusted: yes"
say "OK: $MAC paired and trusted (persisted by bluetoothd)"
start_units
exit $?
