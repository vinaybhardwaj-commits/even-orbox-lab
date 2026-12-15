#!/bin/bash
# ot-vision-install.sh — install ot-vision on orbox3 ONLY.
#   sudo scripts/ot-vision-install.sh [--dry-run] --port 3-7 [--role a] [--bind TAILSCALE_IP] [--view-port 8480]
# --dry-run prints every action and changes nothing. Never opens a camera, never enables or starts a unit, never creates
# the viewer token: units are installed DISABLED; OrbOrch enables them (the exact commands are printed at the end).
# The operator puts /etc/ot-vision/view.token (root:root 0600) in place first.
set -euo pipefail

readonly HOST_OK=orbox3
readonly LIBDIR=/usr/local/lib/ot-vision
ETCDIR=/etc/ot-vision
readonly UNITDIR=/etc/systemd/system
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
src=$(cd "$here/.." && pwd)

dry=0; port=""; role=a; bind=""; view_port=8480; size=1280x720; fps=5
usage() { sed -n '2,5p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) dry=1 ;;
    --port) port=${2:?}; shift ;;
    --role) role=${2:?}; shift ;;
    --bind) bind=${2:?}; shift ;;
    --view-port) view_port=${2:?}; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

# Test-only overrides are honoured only with OT_VISION_TEST_MODE=1 (F13); in production the real hostname is always used.
host=$(hostname -s)
if [ "${OT_VISION_TEST_MODE:-}" = 1 ]; then
  host=${OT_VISION_HOSTNAME_FOR_TEST:-$host}
  ETCDIR=${OT_VISION_ETCDIR_FOR_TEST:-$ETCDIR}
fi
host=${host,,}   # ORB3 reports ORBOX3
if [ "$host" != "$HOST_OK" ]; then
  echo "refusing: this host is '$host', installs run on $HOST_OK only" >&2
  exit 3
fi
[[ $role =~ ^[a-z0-9-]{1,32}$ ]] || { echo "bad --role" >&2; exit 2; }
[[ $port =~ ^[0-9]+-[0-9]+(\.[0-9]+)*$ ]] || { echo "--port must be a USB port path like 3-7 (not /dev/videoN)" >&2; exit 2; }
if [ -n "$bind" ] && ! [[ $bind =~ ^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+$ ]]; then
  echo "--bind must be a tailscale address (100.64.0.0/10); never 0.0.0.0" >&2; exit 2
fi
if [ "$dry" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then echo "run as root (or use --dry-run)" >&2; exit 2; fi

run() { if [ "$dry" -eq 1 ]; then echo "DRY: $*"; else "$@"; fi; }
put() { # put MODE DEST CONTENT
  if [ "$dry" -eq 1 ]; then echo "DRY: write $2 (mode $1):"; printf '%s\n' "$3" | sed 's/^/DRY:   /'; else
    printf '%s\n' "$3" > "$2"; chmod "$1" "$2"; fi
}

id ot-vision >/dev/null 2>&1 || run useradd --system --home-dir /var/lib/ot-vision --shell /usr/sbin/nologin -G video ot-vision
run install -d -m 0755 "$LIBDIR" "$LIBDIR/ot_vision" "$ETCDIR"
for f in "$src"/ot_vision/*.py; do run install -m 0644 "$f" "$LIBDIR/ot_vision/"; done
put 0644 "$ETCDIR/$role.env" "OT_CAM_PORT=$port
OT_CAM_SIZE=$size
OT_CAM_FPS=$fps"
if [ -n "$bind" ]; then
  put 0644 "$ETCDIR/view.env" "OT_VIEW_BIND=$bind
OT_VIEW_PORT=$view_port
OT_VIEW_ROLES=$role"
fi
run install -m 0644 "$src/deploy/ot-cam@.service" "$UNITDIR/ot-cam@.service"
run install -m 0644 "$src/deploy/ot-view.service" "$UNITDIR/ot-view.service"
run systemctl daemon-reload
echo "units installed DISABLED and not started. OrbOrch enables them, in this order:"
echo "  systemctl enable --now ot-cam@$role.service     (opens camera on USB port $port)"
if [ -z "$bind" ]; then
  echo "  ot-view: MISSING --bind <tailscale ip> (re-run with it); not enableable yet"
elif [ ! -f "$ETCDIR/view.token" ]; then
  echo "  ot-view: MISSING $ETCDIR/view.token (root:root 0600, made by the operator); not enableable yet"
else
  echo "  systemctl enable --now ot-view.service"
fi
echo "done (dry-run=$dry)"
