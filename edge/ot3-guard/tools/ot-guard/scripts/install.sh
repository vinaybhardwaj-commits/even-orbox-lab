#!/usr/bin/env bash
# ot-guard install. Hosts: orbox3 (venv /opt/ot-guard/venv) or the Raspberry Pi (system python3). Nothing else.
# Usage: install.sh [--dry-run]
set -euo pipefail

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB=/usr/local/lib/ot-guard
ETC=/etc/ot-guard
VENV=/opt/ot-guard/venv

run() { if [ "$DRY" = 1 ]; then echo "DRY: $*"; else "$@"; fi; }

host="${OT_GUARD_FORCE_HOST:-$(hostname -s)}"
host="${host,,}"
model="$(tr -d '\0' </proc/device-tree/model 2>/dev/null || true)"
if [ "$host" = "orbox3" ]; then
  KIND=orb3
  PY="$VENV/bin/python"
elif [[ "$model" == *"Raspberry Pi"* ]]; then
  KIND=pi
  PY=/usr/bin/python3
else
  echo "refusing: host '$host' is neither orbox3 nor the Raspberry Pi" >&2
  exit 1
fi
echo "ot-guard install: kind=$KIND dry-run=$DRY"

if [ "$KIND" = orb3 ]; then
  run mkdir -p /opt/ot-guard
  run python3 -m venv "$VENV"
  run "$VENV/bin/pip" install --quiet opencv-python-headless numpy
else
  if [ "$DRY" = 0 ]; then "$PY" -c 'import cv2, numpy' || { echo "pi needs python3 cv2 + numpy" >&2; exit 1; }; fi
fi

run install -d -m 0755 "$LIB" "$ETC"
run cp -r "$HERE/ot_guard" "$LIB/"
run install -m 0644 "$HERE/deploy/config.$KIND.json" "$ETC/config.json"
if [ "$DRY" = 1 ]; then
  echo "DRY: sed @PYTHON@=$PY deploy/ot-guard.service > /etc/systemd/system/ot-guard.service"
else
  sed "s|@PYTHON@|$PY|" "$HERE/deploy/ot-guard.service" >/etc/systemd/system/ot-guard.service
  chmod 0644 /etc/systemd/system/ot-guard.service
fi

if [ ! -f "$ETC/notify.env" ]; then
  if [ "$DRY" = 1 ]; then
    echo "DRY: create $ETC/notify.env (root:root 0600) with a random 24-char topic"
  else
    topic="$(python3 -c 'import secrets,string;print("".join(secrets.choice(string.ascii_lowercase+string.digits) for _ in range(24)))')"
    ( umask 077; printf 'NTFY_URL=https://ntfy.sh/%s\n' "$topic" >"$ETC/notify.env" )
    chown root:root "$ETC/notify.env"
    chmod 0600 "$ETC/notify.env"
    echo "topic created"
  fi
else
  echo "notify.env exists, kept"
fi

run install -d -m 0750 /var/lib/ot-guard
run systemctl daemon-reload
run systemctl enable --now ot-guard.service
echo "next: run '$PY -m ot_guard.main baseline all' (from $LIB) when the room is in its normal state"
