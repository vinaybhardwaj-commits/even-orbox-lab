#!/bin/bash
# ot-live-uninstall.sh — remove the live-view units and code from ORB3 or the Pi. Keeps /etc/ot-vision (env, tokens), /var/lib/ot-vision.
#   sudo scripts/ot-live-uninstall.sh [--dry-run]
# ot-guard falls back to opening the cameras itself once the sockets have been gone for 5 minutes.
set -euo pipefail
dry=0
case ${1:-} in --dry-run) dry=1 ;; "") ;; -h|--help) sed -n '2,5p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;; *) echo "unknown option: $1" >&2; exit 2 ;; esac
host=$(hostname -s); model=""; [ -r /proc/device-tree/model ] && model=$(tr -d '\0' </proc/device-tree/model)
if [ "${OT_VISION_TEST_MODE:-}" = 1 ]; then host=${OT_VISION_HOSTNAME_FOR_TEST:-$host}; model=${OT_VISION_MODEL_FOR_TEST:-$model}; fi
host=${host,,}
if [ "$host" = orbox3 ]; then units=(ot-view.service "ot-relay-pull@head-down.service" "ot-relay-pull@head-diag.service" "ot-cam@side.service")
elif [[ $model == *"Raspberry Pi"* ]]; then units=(ot-relay-serve.service "ot-cam@head-down.service" "ot-cam@head-diag.service")
else echo "refusing: host '$host' is neither orbox3 nor the Raspberry Pi" >&2; exit 3; fi
if [ "$dry" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then echo "run as root (or use --dry-run)" >&2; exit 2; fi
run() { if [ "$dry" -eq 1 ]; then echo "DRY: $*"; else "$@"; fi; }
for u in "${units[@]}"; do run systemctl disable --now "$u" || true; done
run rm -f /etc/systemd/system/ot-cam@.service /etc/systemd/system/ot-view.service /etc/systemd/system/ot-relay-pull@.service /etc/systemd/system/ot-relay-serve.service
run rm -rf /etc/systemd/system/ot-view.service.d /usr/local/lib/ot-vision
run systemctl daemon-reload
echo "kept: /etc/ot-vision (env, tokens), /var/lib/ot-vision"
