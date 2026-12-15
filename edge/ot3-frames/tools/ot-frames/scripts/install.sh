#!/usr/bin/env bash
# ot-frames install. Hosts: orbox3 or pi. Unit installed DISABLED; the orchestrator enables it. Usage: install.sh [--dry-run]
set -euo pipefail
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB=/usr/local/lib/ot-frames; ETC=/etc/ot-frames
run() { if [ "$DRY" = 1 ]; then echo "DRY: $*"; else "$@"; fi; }
host="${OT_FRAMES_FORCE_HOST:-$(hostname -s)}"; host="${host,,}"
# F3: interpreter with cv2+numpy. Override with OT_FRAMES_PY; ORB3 has cv2 only in the ot-guard venv.
case "$host" in
  orbox3) KIND=orbox3; PY="${OT_FRAMES_PY:-/opt/ot-guard/venv/bin/python}"; AFTER="ot-cam@side.service"; SSHU="${OT_FRAMES_SSH_USER:-orbox3}" ;;
  pi) KIND=pi; PY="${OT_FRAMES_PY:-/usr/bin/python3}"; AFTER="ot-cam@head-diag.service ot-cam@head-down.service"; SSHU="${OT_FRAMES_SSH_USER:-vinay}" ;;
  *) echo "refusing: host '$host' is neither orbox3 nor pi" >&2; exit 1 ;; esac
echo "ot-frames install: kind=$KIND dry-run=$DRY"
"$PY" -c "import cv2, numpy" 2>/dev/null || { echo "need cv2+numpy in $PY (set OT_FRAMES_PY)" >&2; [ "$DRY" = 1 ] || exit 1; }
# dedicated user in group ot-vision (reads the sockets); the t4 ssh user joins group ot-frames to move cleared files
getent group ot-frames >/dev/null || run groupadd --system ot-frames
id ot-frames >/dev/null 2>&1 || run useradd --system --gid ot-frames --groups ot-vision --no-create-home --shell /usr/sbin/nologin ot-frames
run usermod -aG ot-frames "$SSHU"
run install -d -m 0755 "$LIB" "$ETC"
run install -d -m 2775 -o ot-frames -g ot-frames /var/lib/ot-frames
run cp -r "$HERE/ot_frames" "$LIB/"
run install -m 0644 "$HERE/deploy/config.$KIND.json" "$ETC/config.json"
if [ "$DRY" = 1 ]; then echo "DRY: sed @PYTHON@=$PY @AFTER@=$AFTER deploy/ot-frames.service > /etc/systemd/system/ot-frames.service"
else sed -e "s|@PYTHON@|$PY|" -e "s|@AFTER@|$AFTER|" "$HERE/deploy/ot-frames.service" >/etc/systemd/system/ot-frames.service
  chmod 0644 /etc/systemd/system/ot-frames.service; systemctl daemon-reload; fi
echo "installed, NOT enabled. Orchestrator: systemctl enable --now ot-frames. The t4 ssh user must re-login for the new group; ot_frames in $LIB is used by clear.py (needs python3 there)."
