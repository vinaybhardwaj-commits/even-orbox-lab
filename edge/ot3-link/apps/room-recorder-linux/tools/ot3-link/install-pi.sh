#!/usr/bin/env bash
# install-pi.sh [--dry-run] NAP_MAC=<orb3 bluetooth MAC> : install the ot3-link
# Pi side (PANU client, watchdog, chrony sources, health timer). Idempotent.
# Run as root ON the Pi (hostname pi, aarch64, Raspberry Pi 4). Refuses elsewhere.
# NAP_MAC may also be given as env var; if absent an existing
# /etc/ot3-link/pan.conf is kept, else a placeholder is written and the
# connect unit is installed but not started.
# --wifi-5ghz-first (optional, OFF by default): make wlan0 prefer EHRC 5 GHz with
# a 2.4 GHz fallback block in the existing /etc/wpa_supplicant/wlan0-custom.conf.
# --dry-run prints every action and changes nothing (host check overrides:
# OT3_HOSTNAME_OVERRIDE / OT3_ARCH_OVERRIDE, honoured only with --dry-run).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/ot3-install-lib.sh
. "$HERE/lib/ot3-install-lib.sh"

# --- apt packages (explicit) ---
WIFI_5GHZ_FIRST=0
PACKAGES=(bluez python3-dbus chrony iproute2 iputils-ping python3 openssh-server rsync iperf3 iw)

parse_common_args "$@"
for a in "${EXTRA_ARGS[@]}"; do
  case $a in
    NAP_MAC=*) NAP_MAC=${a#NAP_MAC=} ;;
    --wifi-5ghz-first) WIFI_5GHZ_FIRST=1 ;;
    *) die "unknown argument: $a" ;;
  esac
done
NAP_MAC=${NAP_MAC:-}
if [[ -n $NAP_MAC && ! $NAP_MAC =~ ^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$ ]]; then
  die "NAP_MAC is not a MAC address"
fi
check_host pi aarch64
grep -q 'Raspberry Pi 4' /proc/device-tree/model 2>/dev/null || ((DRY_RUN)) || die "not a Raspberry Pi 4"
require_root

install_packages "${PACKAGES[@]}"
check_chrony_dirs

put "$HERE/pi/ot3-pan-connect.sh" "$LIBDIR/ot3-pan-connect.sh" 0755
put "$HERE/pi/ot3-pan-watchdog.sh" "$LIBDIR/ot3-pan-watchdog.sh" 0755
put "$HERE/common/ot3_health.py" "$LIBDIR/ot3_health.py" 0755
put "$HERE/common/ot3_pan_dbus.py" "$LIBDIR/ot3_pan_dbus.py" 0755
put "$HERE/pair.sh" "$LIBDIR/pair.sh" 0755
put "$HERE/README.md" "$LIBDIR/README.md" 0644

put "$HERE/pi/ot3-pan-connect.service" "$UNITDIR/ot3-pan-connect.service" 0644
put "$HERE/pi/ot3-pan-watchdog.service" "$UNITDIR/ot3-pan-watchdog.service" 0644
put "$HERE/pi/ot3-pan-watchdog.timer" "$UNITDIR/ot3-pan-watchdog.timer" 0644
put "$HERE/common/ot3-health.service" "$UNITDIR/ot3-health.service" 0644
put "$HERE/common/ot3-health.timer" "$UNITDIR/ot3-health.timer" 0644

if [[ -n $NAP_MAC ]]; then
  put_text "$CONFDIR/pan.conf" 0644 "# ot3-link Pi: ORB3 Bluetooth address (the NAP)
NAP_MAC=$NAP_MAC"
else
  put_text_once "$CONFDIR/pan.conf" 0644 "# ot3-link Pi: ORB3 Bluetooth address (the NAP). Set before enabling.
NAP_MAC="
fi
put_text "$CONFDIR/health.env" 0644 "OT3_ROLE=pi
OT3_PEER_IP=10.77.0.1
OT3_PEER_MAC=${NAP_MAC}"
run install -d -m 0755 "$STATEDIR"

if [[ -d /etc/NetworkManager/conf.d ]] || ((DRY_RUN)); then
  put "$HERE/orb3/NetworkManager-ot3-pan0.conf" /etc/NetworkManager/conf.d/90-ot3-pan0.conf 0644
fi

put "$HERE/pi/ot3-link.sources" /etc/chrony/sources.d/ot3-link.sources 0644
put "$HERE/pi/chrony-ot3-link.conf" /etc/chrony/conf.d/ot3-link.conf 0644

daemon_reload
run systemctl enable bluetooth.service
bt_autoenable
bt_radio_ready
have_mac=0
if [[ -n $NAP_MAC ]] || grep -Eq '^NAP_MAC=([0-9A-Fa-f]{2}:){5}' "$CONFDIR/pan.conf" 2>/dev/null; then have_mac=1; fi
# Never start connect/watchdog before a bond exists: bluetoothd would ask for
# an agent that is not there. Enable only; pair.sh starts them after pairing.
run systemctl enable ot3-pan-connect.service ot3-pan-watchdog.timer
if ((have_mac)); then
  log "units ENABLED but NOT started: run pair.sh <ORB3_MAC> --initiate; it starts them once bonded"
else
  log "NAP_MAC not set: units enabled, not started (re-run with NAP_MAC=...)"
fi
run systemctl enable --now ot3-health.timer
# F6: noble chrony.conf has "makestep 1 3" AFTER confdir, which overrides our
# conf.d "makestep 1 -1". Comment it out and assert the effective value.
if ((DRY_RUN)) || grep -q '^makestep 1 3$' /etc/chrony/chrony.conf; then
  run sed -i 's|^makestep 1 3$|#&  # ot3-link: see conf.d/ot3-link.conf|' /etc/chrony/chrony.conf
fi
if ((DRY_RUN)); then
  printf '[dry-run] assert: chronyd -p | grep ^makestep | tail -1 == "makestep 1 -1"\n'
else
  [[ $(chronyd -p -f /etc/chrony/chrony.conf 2>/dev/null | grep '^makestep' | tail -1) == "makestep 1 -1" ]] ||
    die "effective makestep is not 'makestep 1 -1'"
fi
chrony_reload
if [[ ${WIFI_5GHZ_FIRST:-0} == 1 ]]; then
  put "$HERE/pi/wifi-5ghz-first.sh" "$LIBDIR/wifi-5ghz-first.sh" 0755
  if ((DRY_RUN)); then "$HERE/pi/wifi-5ghz-first.sh" --dry-run; else "$LIBDIR/wifi-5ghz-first.sh"; fi
fi
log "done. Pair with pair.sh <ORB3_MAC> on both hosts (see README)."
