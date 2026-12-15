#!/usr/bin/env bash
# uninstall-pi.sh [--dry-run] [--purge-data] : remove the ot3-link Pi side.
# Leaves apt packages and Bluetooth pairings. --purge-data also deletes
# /var/lib/ot3-link and /etc/ot3-link. Idempotent. Runs only on the Pi (hostname pi).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/ot3-install-lib.sh
. "$HERE/lib/ot3-install-lib.sh"
parse_common_args "$@"
PURGE=0
for a in "${EXTRA_ARGS[@]}"; do
  case $a in --purge-data) PURGE=1 ;; *) die "unknown argument: $a" ;; esac
done
check_host pi aarch64
grep -q 'Raspberry Pi 4' /proc/device-tree/model 2>/dev/null || ((DRY_RUN)) || die "not a Raspberry Pi 4"
require_root

for u in ot3-pan-watchdog.timer ot3-pan-watchdog.service ot3-health.timer ot3-health.service ot3-pan-connect.service; do
  run systemctl disable --now "$u" 2>/dev/null || true
done
run rm -f "$UNITDIR/ot3-pan-connect.service" "$UNITDIR/ot3-pan-watchdog.service" \
  "$UNITDIR/ot3-pan-watchdog.timer" "$UNITDIR/ot3-health.service" "$UNITDIR/ot3-health.timer"
run rm -f /etc/NetworkManager/conf.d/90-ot3-pan0.conf /etc/chrony/sources.d/ot3-link.sources /etc/chrony/conf.d/ot3-link.conf
run rm -rf "$LIBDIR" # wifi edits (if any) are not reverted: restore the .ot3-bak-* file by hand
((PURGE == 0)) || run rm -rf "$STATEDIR" "$CONFDIR"
run sed -i 's|^#makestep 1 3  # ot3-link: see conf.d/ot3-link.conf$|makestep 1 3|' /etc/chrony/chrony.conf
daemon_reload
chrony_reload
log "removed"
