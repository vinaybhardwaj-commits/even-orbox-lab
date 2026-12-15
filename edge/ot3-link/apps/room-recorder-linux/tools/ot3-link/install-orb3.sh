#!/usr/bin/env bash
# install-orb3.sh [--dry-run] : install the ot3-link ORB3 side (Bluetooth NAP,
# chrony server drop-in, btusb no-autosuspend, health timer). Idempotent.
# Run as root ON ORB3 (hostname orbox3, x86_64). Refuses elsewhere.
# --stand-in=UbuntuYoga (or Asus-Ubuntu) : install the ORB3 role on the stand-in host. The value
# must equal the real hostname AND be on the constant allow list; never orbox3.
# --dry-run prints every action and changes nothing (host check overrides:
# OT3_HOSTNAME_OVERRIDE / OT3_ARCH_OVERRIDE, honoured only with --dry-run).
# Env: PI_MAC=<aa:bb:..> optional, written to /etc/ot3-link/health.env.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/ot3-install-lib.sh
. "$HERE/lib/ot3-install-lib.sh"

# --- apt packages (explicit) ---
PACKAGES=(bluez python3-dbus chrony iproute2 iputils-ping python3 openssh-client rsync iperf3)

parse_common_args "$@"
((${#EXTRA_ARGS[@]} == 0)) || die "unknown argument(s): ${EXTRA_ARGS[*]}"
OT3_STAND_IN_ALLOWED=(Asus-Ubuntu UbuntuYoga)
check_host orbox3 x86_64
require_root

install_packages "${PACKAGES[@]}"
check_chrony_dirs

# scripts + docs
put "$HERE/orb3/ot3-nap-prep.sh" "$LIBDIR/ot3-nap-prep.sh" 0755
put "$HERE/common/ot3_health.py" "$LIBDIR/ot3_health.py" 0755
put "$HERE/common/ot3_pan_dbus.py" "$LIBDIR/ot3_pan_dbus.py" 0755
put "$HERE/pair.sh" "$LIBDIR/pair.sh" 0755
put "$HERE/README.md" "$LIBDIR/README.md" 0644

# units
put "$HERE/orb3/ot3-nap.service" "$UNITDIR/ot3-nap.service" 0644
put "$HERE/common/ot3-health.service" "$UNITDIR/ot3-health.service" 0644
put "$HERE/common/ot3-health.timer" "$UNITDIR/ot3-health.timer" 0644

# health env
put_text "$CONFDIR/health.env" 0644 "OT3_ROLE=orb3
OT3_PEER_IP=10.77.0.2
OT3_PEER_MAC=${PI_MAC:-}"
run install -d -m 0755 "$STATEDIR"
stand_in_marker

# btusb: no autosuspend (module option applies at next module load/boot;
# the udev rule applies power/control=on to the live device now)
put "$HERE/orb3/btusb-ot3.conf" /etc/modprobe.d/ot3-btusb.conf 0644
put "$HERE/orb3/81-ot3-btusb.rules" /etc/udev/rules.d/81-ot3-btusb.rules 0644

# NetworkManager must not touch pan0/bnep*
if [[ -d /etc/NetworkManager/conf.d ]] || ((DRY_RUN)); then
  put "$HERE/orb3/NetworkManager-ot3-pan0.conf" /etc/NetworkManager/conf.d/90-ot3-pan0.conf 0644
fi

# chrony drop-in (validated before restart)
put "$HERE/orb3/chrony-ot3-link.conf" /etc/chrony/conf.d/ot3-link.conf 0644

daemon_reload
run udevadm control --reload
run udevadm trigger --subsystem-match=usb --attr-match=idVendor=8087 --action=add
run systemctl enable bluetooth.service
bt_autoenable
bt_radio_ready
run systemctl enable ot3-nap.service # WantedBy bluetooth.service too (F3)
run systemctl enable --now ot3-nap.service
run systemctl enable --now ot3-health.timer
chrony_reload
if [[ -d /etc/NetworkManager/conf.d ]] && ((CHANGED)); then
  run systemctl reload NetworkManager
fi
log "done. Next: pair.sh <PI_MAC> on both hosts (see README), then set PI_MAC in $CONFDIR/health.env"
