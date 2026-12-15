#!/usr/bin/env bash
# ot-labcap install. Hosts: orbox3 or pi (hostname, lower-cased). Units are installed DISABLED; the orchestrator enables them.
# Usage: install.sh [--dry-run]
set -euo pipefail

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB=/usr/local/lib/ot-labcap
ETC=/etc/ot-labcap
PY=/usr/bin/python3

run() { if [ "$DRY" = 1 ]; then echo "DRY: $*"; else "$@"; fi; }

host="${OT_LABCAP_FORCE_HOST:-$(hostname -s)}"
host="${host,,}"
case "$host" in
  orbox3) KIND=orbox3 ;;
  pi) KIND=pi ;;
  *) echo "refusing: host '$host' is neither orbox3 nor pi" >&2; exit 1 ;;
esac
echo "ot-labcap install: kind=$KIND dry-run=$DRY"

if ! command -v arecord >/dev/null 2>&1; then
  echo "missing arecord (alsa-utils)" >&2
  [ "$DRY" = 1 ] || exit 1
fi
if ! command -v flac >/dev/null 2>&1 && ! command -v sox >/dev/null 2>&1; then
  echo "need flac or sox (apt install flac)" >&2
  [ "$DRY" = 1 ] || exit 1
fi

run install -d -m 0755 "$LIB" "$ETC"
run cp -r "$HERE/ot_labcap" "$LIB/"
run install -m 0644 "$HERE/deploy/config.$KIND.json" "$ETC/config.json"
if [ "$DRY" = 1 ]; then
  echo "DRY: sed @PYTHON@=$PY deploy/ot-labcap@.service > /etc/systemd/system/ot-labcap@.service"
else
  sed "s|@PYTHON@|$PY|" "$HERE/deploy/ot-labcap@.service" >/etc/systemd/system/ot-labcap@.service
  chmod 0644 /etc/systemd/system/ot-labcap@.service
  systemctl daemon-reload
fi
echo "installed, NOT enabled. Orchestrator: systemctl enable --now ot-labcap@<role> for each role in $ETC/config.json"
