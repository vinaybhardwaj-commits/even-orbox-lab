#!/bin/bash
# ot-vision-uninstall.sh — remove units and code from orbox3 ONLY. Keeps /var/lib/ot-vision (events) and /etc/ot-vision.
#   sudo scripts/ot-vision-uninstall.sh [--dry-run] [--role a]
set -euo pipefail
dry=0; role=a
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) dry=1 ;;
    --role) role=${2:?}; shift ;;
    -h|--help) sed -n '2,3p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
host=$(hostname -s)
# test-only override honoured only with OT_VISION_TEST_MODE=1 (F13)
[ "${OT_VISION_TEST_MODE:-}" = 1 ] && host=${OT_VISION_HOSTNAME_FOR_TEST:-$host}
host=${host,,}
[ "$host" = orbox3 ] || { echo "refusing: this host is '$host', uninstalls run on orbox3 only" >&2; exit 3; }
[[ $role =~ ^[a-z0-9-]{1,32}$ ]] || { echo "bad --role" >&2; exit 2; }
if [ "$dry" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then echo "run as root (or use --dry-run)" >&2; exit 2; fi
run() { if [ "$dry" -eq 1 ]; then echo "DRY: $*"; else "$@"; fi; }
run systemctl disable --now "ot-cam@$role.service" || true
run systemctl disable --now ot-view.service || true
run rm -f /etc/systemd/system/ot-cam@.service /etc/systemd/system/ot-view.service
run rm -rf /usr/local/lib/ot-vision
run systemctl daemon-reload
echo "kept: /var/lib/ot-vision (events), /etc/ot-vision (env, token)"
