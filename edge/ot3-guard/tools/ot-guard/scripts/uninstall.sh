#!/usr/bin/env bash
# ot-guard uninstall. Keeps /var/lib/ot-guard (events) and /etc/ot-guard/notify.env unless --purge.
# Usage: uninstall.sh [--dry-run] [--purge]
set -euo pipefail

DRY=0
PURGE=0
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --purge) PURGE=1 ;;
    *) echo "unknown arg $a" >&2; exit 2 ;;
  esac
done
run() { if [ "$DRY" = 1 ]; then echo "DRY: $*"; else "$@"; fi; }

host="${OT_GUARD_FORCE_HOST:-$(hostname -s)}"
host="${host,,}"
model="$(tr -d '\0' </proc/device-tree/model 2>/dev/null || true)"
if [ "$host" != "orbox3" ] && [[ "$model" != *"Raspberry Pi"* ]]; then
  echo "refusing: host '$host' is neither orbox3 nor the Raspberry Pi" >&2
  exit 1
fi

run systemctl disable --now ot-guard.service || true
run rm -f /etc/systemd/system/ot-guard.service
run systemctl daemon-reload
run rm -rf /usr/local/lib/ot-guard /opt/ot-guard
if [ "$PURGE" = 1 ]; then
  run rm -rf /var/lib/ot-guard /etc/ot-guard
fi
echo "ot-guard removed (purge=$PURGE)"
