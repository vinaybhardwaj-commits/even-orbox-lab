#!/usr/bin/env bash
# ot3-pan-watchdog.sh: run every 30 s by ot3-pan-watchdog.timer.
# 3 consecutive ping misses -> restart ot3-pan-connect.
# 3 consecutive restarts that did not restore the link -> restart bluetooth.
set -u
PEER=${OT3_PEER_IP:-10.77.0.1}
STATE=${OT3_STATE_DIR:-/var/lib/ot3-link}/watchdog.state
CONNECT_UNIT=ot3-pan-connect.service
MISS_LIMIT=3
RESTART_FAIL_LIMIT=3
BT_RESTART_MIN_GAP_S=1800

misses=0
restart_fails=0
last_bt_restart=0
# shellcheck source=/dev/null
[[ -r $STATE ]] && . "$STATE"
[[ $misses =~ ^[0-9]+$ ]] || misses=0
[[ $restart_fails =~ ^[0-9]+$ ]] || restart_fails=0
[[ $last_bt_restart =~ ^[0-9]+$ ]] || last_bt_restart=0

save() {
  mkdir -p "$(dirname "$STATE")"
  printf 'misses=%s\nrestart_fails=%s\nlast_bt_restart=%s\n' "$misses" "$restart_fails" "$last_bt_restart" >"$STATE.tmp" && mv -f "$STATE.tmp" "$STATE"
}

# A deliberately stopped connect unit is not our business.
unit_state=$(systemctl is-active "$CONNECT_UNIT" 2>/dev/null)
if [[ $unit_state == inactive ]]; then
  echo "ot3-pan-watchdog: $CONNECT_UNIT inactive (stopped on purpose?), skipping"
  exit 0
fi

if ping -c 1 -W 3 "$PEER" >/dev/null 2>&1; then
  if ((misses > 0 || restart_fails > 0)); then echo "ot3-pan-watchdog: link recovered"; fi
  misses=0
  restart_fails=0
  save
  exit 0
fi

misses=$((misses + 1))
echo "ot3-pan-watchdog: miss $misses/$MISS_LIMIT pinging $PEER"
if ((misses >= MISS_LIMIT)); then
  restart_fails=$((restart_fails + 1))
  misses=0
  now=$(date +%s)
  if ((restart_fails >= RESTART_FAIL_LIMIT)); then
    if ((now - last_bt_restart >= BT_RESTART_MIN_GAP_S)); then
      echo "ot3-pan-watchdog: $restart_fails restarts did not help; restarting bluetooth.service"
      systemctl restart bluetooth.service
      last_bt_restart=$now
    else
      echo "ot3-pan-watchdog: bluetooth restart suppressed (<30 min since the last)"
    fi
    restart_fails=0
  fi
  # "activating" means systemd is already retrying (RestartSec backoff): leave it.
  if [[ $unit_state == active ]]; then
    echo "ot3-pan-watchdog: restarting $CONNECT_UNIT (attempt $restart_fails/$RESTART_FAIL_LIMIT)"
    systemctl restart "$CONNECT_UNIT"
  fi
fi
save
