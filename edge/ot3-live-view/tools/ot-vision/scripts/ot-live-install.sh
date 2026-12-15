#!/bin/bash
# ot-live-install.sh — install the OT3 live view on ORB3 (orbox3) or on the Pi. Nothing else is accepted.
#   sudo scripts/ot-live-install.sh [--dry-run] [--bind IP] [--pi-ip IP] [--relay-port N] [--view-port N] [--relay-token-stdin]
# ORB3: ot-cam@side, ot-relay-pull@head-down/@head-diag, ot-view.  Pi: ot-cam@head-down/@head-diag (analysis off), ot-relay-serve.
# --dry-run prints every action and changes nothing. Units are installed DISABLED and never started: OrbOrch enables them
# (exact commands printed at the end). Never touches ot-guard, its baseline or its state. Never prints a token.
# relay.token (root:root 0600) must be the SAME file on both hosts: the Pi creates it if absent; ORB3 creates nothing and
# takes it from stdin:  ssh pi 'sudo cat /etc/ot-vision/relay.token' | sudo scripts/ot-live-install.sh --relay-token-stdin
set -euo pipefail

readonly LIBDIR=/usr/local/lib/ot-vision
readonly UNITDIR=/etc/systemd/system
ETCDIR=/etc/ot-vision
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
src=$(cd "$here/.." && pwd)

dry=0; bind=""; pi_ip=100.99.87.10; relay_port=8481; view_port=8480; token_stdin=0
usage() { sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) dry=1 ;;
    --bind) bind=${2:?}; shift ;;
    --pi-ip) pi_ip=${2:?}; shift ;;
    --relay-port) relay_port=${2:?}; shift ;;
    --view-port) view_port=${2:?}; shift ;;
    --relay-token-stdin) token_stdin=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

host=$(hostname -s)
model=""; [ -r /proc/device-tree/model ] && model=$(tr -d '\0' </proc/device-tree/model)
# Test-only overrides are honoured only with OT_VISION_TEST_MODE=1; in production the real host is always used.
if [ "${OT_VISION_TEST_MODE:-}" = 1 ]; then
  host=${OT_VISION_HOSTNAME_FOR_TEST:-$host}
  model=${OT_VISION_MODEL_FOR_TEST:-$model}
  ETCDIR=${OT_VISION_ETCDIR_FOR_TEST:-$ETCDIR}
fi
host=${host,,}
if [ "$host" = orbox3 ]; then
  kind=orb3
elif [[ $model == *"Raspberry Pi"* ]]; then
  kind=pi
else
  echo "refusing: host '$host' is neither orbox3 nor the Raspberry Pi" >&2
  exit 3
fi

ts_re='^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+$'
[[ $relay_port =~ ^[0-9]{2,5}$ && $view_port =~ ^[0-9]{2,5}$ ]] || { echo "bad port" >&2; exit 2; }
[[ $pi_ip =~ $ts_re ]] || { echo "--pi-ip must be a tailscale address (100.64.0.0/10)" >&2; exit 2; }
if [ -z "$bind" ]; then
  if [ "$kind" = pi ]; then bind=$pi_ip; else bind=100.125.97.127; fi
fi
[[ $bind =~ $ts_re ]] || { echo "--bind must be a tailscale address (100.64.0.0/10); never 0.0.0.0" >&2; exit 2; }
if [ "$dry" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then echo "run as root (or use --dry-run)" >&2; exit 2; fi

run() { if [ "$dry" -eq 1 ]; then echo "DRY: $*"; else "$@"; fi; }
put() { # put MODE DEST CONTENT
  if [ "$dry" -eq 1 ]; then echo "DRY: write $2 (mode $1):"; printf '%s\n' "$3" | sed 's/^/DRY:   /'; else
    printf '%s\n' "$3" > "$2"; chmod "$1" "$2"; fi
}

if [ "$kind" = orb3 ]; then
  # ot-cam@side runs the system python3 with analysis on and imports numpy
  if [ "$dry" -eq 1 ]; then
    echo "DRY: check python3 -c 'import numpy'"
  else
    python3 -c 'import numpy' 2>/dev/null || { echo "orbox3 needs numpy for the system python3 (ot-cam@side analysis); install python3-numpy" >&2; exit 1; }
  fi
fi
if [ "$kind" = pi ]; then
  # the Pi streams the cameras' own MJPEG through ffmpeg (-c copy) and runs the system python3
  if [ "$dry" -eq 1 ]; then
    echo "DRY: check ffmpeg, python3 present"
  else
    command -v ffmpeg >/dev/null || { echo "pi needs ffmpeg (apt install ffmpeg)" >&2; exit 1; }
    command -v python3 >/dev/null || { echo "pi needs python3" >&2; exit 1; }
  fi
fi

id ot-vision >/dev/null 2>&1 || run useradd --system --home-dir /var/lib/ot-vision --shell /usr/sbin/nologin -G video ot-vision
run install -d -m 0755 "$LIBDIR" "$LIBDIR/ot_vision" "$ETCDIR"
for f in "$src"/ot_vision/*.py; do run install -m 0644 "$f" "$LIBDIR/ot_vision/"; done
# /run/ot-vision must exist at boot before ot-guard (ReadWritePaths=-/run/ot-vision is dropped if the path is missing)
put 0644 /etc/tmpfiles.d/ot-vision.conf "d /run/ot-vision 0750 ot-vision ot-vision -"
run systemd-tmpfiles --create /etc/tmpfiles.d/ot-vision.conf
run install -m 0644 "$src/deploy/ot-cam@.service" "$UNITDIR/ot-cam@.service"

if [ "$kind" = orb3 ]; then
  put 0644 "$ETCDIR/side.env" "OT_CAM_PORT=3-8
OT_CAM_SIZE=1280x720
OT_CAM_FPS=5
OT_CAM_ANALYSIS=on"
  put 0644 "$ETCDIR/relay-pull.env" "OT_RELAY_HOST=$pi_ip
OT_RELAY_PORT=$relay_port"
  put 0644 "$ETCDIR/view.env" "OT_VIEW_BIND=$bind
OT_VIEW_PORT=$view_port
OT_VIEW_ROLES=side,head-down,head-diag
OT_VIEW_ARGS=\"--live --guard-health /run/ot-vision/guard-health.json --relay-host $pi_ip --relay-port $relay_port --relay-token-file cred:relay.token\""
  run install -m 0644 "$src/deploy/ot-view.service" "$UNITDIR/ot-view.service"
  run install -m 0644 "$src/deploy/ot-relay-pull@.service" "$UNITDIR/ot-relay-pull@.service"
  run install -d -m 0755 "$UNITDIR/ot-view.service.d"
  put 0644 "$UNITDIR/ot-view.service.d/live.conf" "[Service]
LoadCredential=relay.token:$ETCDIR/relay.token"
else
  put 0644 "$ETCDIR/head-down.env" "OT_CAM_PORT=1-1.2
OT_CAM_SIZE=640x360
OT_CAM_FPS=5
OT_CAM_ANALYSIS=off"
  put 0644 "$ETCDIR/head-diag.env" "OT_CAM_PORT=1-1.1
OT_CAM_SIZE=640x360
OT_CAM_FPS=5
OT_CAM_ANALYSIS=off"
  put 0644 "$ETCDIR/relay.env" "OT_RELAY_BIND=$bind
OT_RELAY_PORT=$relay_port
OT_RELAY_ROLES=head-down,head-diag"
  run install -m 0644 "$src/deploy/ot-relay-serve.service" "$UNITDIR/ot-relay-serve.service"
fi

# the shared relay token: never echoed
have_token=0
if [ -f "$ETCDIR/relay.token" ]; then
  have_token=1
  echo "relay.token exists, kept"
elif [ "$token_stdin" -eq 1 ]; then
  if [ "$dry" -eq 1 ]; then echo "DRY: write $ETCDIR/relay.token from stdin (root:root 0600)"; have_token=1; else
    ( umask 077; head -c 4096 > "$ETCDIR/relay.token.new" )
    if [ "$(tr -d '[:space:]' < "$ETCDIR/relay.token.new" | wc -c)" -lt 16 ]; then rm -f "$ETCDIR/relay.token.new"; echo "token from stdin too short" >&2; exit 2; fi
    chown root:root "$ETCDIR/relay.token.new"; chmod 0600 "$ETCDIR/relay.token.new"; mv "$ETCDIR/relay.token.new" "$ETCDIR/relay.token"
    have_token=1; echo "relay.token written from stdin"
  fi
elif [ "$kind" = pi ]; then
  if [ "$dry" -eq 1 ]; then echo "DRY: create $ETCDIR/relay.token (random, root:root 0600)"; have_token=1; else
    ( umask 077; head -c 32 /dev/urandom | base64 -w0 | tr -d '/+=' > "$ETCDIR/relay.token" )
    chown root:root "$ETCDIR/relay.token"; chmod 0600 "$ETCDIR/relay.token"
    have_token=1; echo "relay.token created (copy it to ORB3 with --relay-token-stdin; never printed)"
  fi
fi

run systemctl daemon-reload
echo "units installed DISABLED and not started. OrbOrch enables them, in this order:"
if [ "$kind" = pi ]; then
  echo "  systemctl enable --now ot-cam@head-down.service ot-cam@head-diag.service   (opens the cameras on USB ports 1-1.2, 1-1.1)"
  if [ "$have_token" -eq 1 ]; then echo "  systemctl enable --now ot-relay-serve.service   (tailscale $bind:$relay_port, token required)"
  else echo "  ot-relay-serve: MISSING $ETCDIR/relay.token; not enableable yet"; fi
else
  echo "  systemctl enable --now ot-cam@side.service                 (opens the camera on USB port 3-8)"
  if [ "$have_token" -eq 1 ]; then echo "  systemctl enable --now ot-relay-pull@head-down.service ot-relay-pull@head-diag.service"
  else echo "  ot-relay-pull: MISSING $ETCDIR/relay.token (same file as the Pi's); not enableable yet"; fi
  if [ ! -f "$ETCDIR/view.token" ]; then echo "  ot-view: MISSING $ETCDIR/view.token (root:root 0600, made by the operator); not enableable yet"
  elif [ "$have_token" -eq 0 ]; then echo "  ot-view: MISSING $ETCDIR/relay.token; not enableable yet"
  else echo "  systemctl enable --now ot-view.service"; fi
  echo "  then ot-guard (separate install): scripts/install.sh re-reads deploy/config.orb3.json; run 'ot_guard.main rebase side'"
fi
echo "done (dry-run=$dry)"
