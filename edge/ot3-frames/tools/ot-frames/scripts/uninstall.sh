#!/usr/bin/env bash
# Removes the ot-frames unit and code. Keeps /var/lib/ot-frames (frames) unless --purge-frames. Usage: uninstall.sh [--dry-run] [--purge-frames]
set -euo pipefail
DRY=0; PURGE=0
for x in "$@"; do [ "$x" = "--dry-run" ] && DRY=1; [ "$x" = "--purge-frames" ] && PURGE=1; done
host="${OT_FRAMES_FORCE_HOST:-$(hostname -s)}"; host="${host,,}"
case "$host" in orbox3|pi) ;; *) echo "refusing: host '$host' is neither orbox3 nor pi" >&2; exit 1 ;; esac
run() { if [ "$DRY" = 1 ]; then echo "DRY: $*"; else "$@"; fi; }
run systemctl disable --now ot-frames || true
run rm -f /etc/systemd/system/ot-frames.service
run rm -rf /usr/local/lib/ot-frames /etc/ot-frames
[ "$DRY" = 1 ] || systemctl daemon-reload
[ "$PURGE" = 1 ] && run rm -rf /var/lib/ot-frames
echo removed
