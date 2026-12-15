#!/usr/bin/env bash
# Stops and removes ot-labcap units and code. Keeps /var/lib/ot-labcap (audio) unless --purge-audio.
set -euo pipefail
for u in $(systemctl list-units --all --plain --no-legend 'ot-labcap@*' | awk '{print $1}'); do
  systemctl disable --now "$u" || true
done
rm -f /etc/systemd/system/ot-labcap@.service
rm -rf /usr/local/lib/ot-labcap /etc/ot-labcap
systemctl daemon-reload
[ "${1:-}" = "--purge-audio" ] && rm -rf /var/lib/ot-labcap
echo removed
