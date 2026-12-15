#!/usr/bin/env bash
# uninstall-orb3.sh [--dry-run] [--purge-data] : remove the ot3-link ORB3 side.
# Leaves apt packages and Bluetooth pairings. --purge-data also deletes
# /var/lib/ot3-link and /etc/ot3-link. Idempotent. Runs only on orbox3.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/ot3-install-lib.sh
. "$HERE/lib/ot3-install-lib.sh"
parse_common_args "$@"
PURGE=0
for a in "${EXTRA_ARGS[@]}"; do
  case $a in --purge-data) PURGE=1 ;; *) die "unknown argument: $a" ;; esac
done
OT3_STAND_IN_ALLOWED=(Asus-Ubuntu UbuntuYoga)
check_host orbox3 x86_64
require_root

for u in ot3-health.timer ot3-health.service ot3-nap.service; do
  run systemctl disable --now "$u" 2>/dev/null || true
done
run rm -f "$UNITDIR/ot3-nap.service" "$UNITDIR/ot3-health.service" "$UNITDIR/ot3-health.timer"
run rm -f /etc/modprobe.d/ot3-btusb.conf /etc/udev/rules.d/81-ot3-btusb.rules
run rm -f /etc/NetworkManager/conf.d/90-ot3-pan0.conf /etc/chrony/conf.d/ot3-link.conf
run rm -rf "$LIBDIR"
run rm -f "$CONFDIR/STAND-IN"
((PURGE == 0)) || run rm -rf "$STATEDIR" "$CONFDIR"
run ip link del pan0 2>/dev/null || true
daemon_reload
run udevadm control --reload
chrony_reload
log "removed (btusb option lasts until next module load/boot)"
