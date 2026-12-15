#!/bin/bash
# Idempotent install of the OT3 HL7 listener on orbox3 or pi. Run from t4:  ./deploy.sh <orbox3|pi> [--check|--dry-run]
# Files are copied to a temp name on the host, sha256-verified there, then moved into place (a cut stream can never leave a short script).
# Network config changes only if the installed file / nmcli profile differs. The service is restarted ONLY when the listener or the unit changed
# (a restart costs ~20 s of feed: deploy outside cases). Prints what changed, or "no change".
# Test hooks: DEPLOY_ROOT (path prefix on the "host"), DEPLOY_SSH (ssh replacement).
set -euo pipefail
HOST=${1:?usage: deploy.sh <orbox3|pi> [--check|--dry-run]}; MODE=${2:-}
case "$HOST" in orbox3|pi) ;; *) echo "host must be orbox3 or pi" >&2; exit 2;; esac
case "$MODE" in ""|--check|--dry-run) ;; *) echo "unknown option $MODE" >&2; exit 2;; esac
CHECK=0; [ -n "$MODE" ] && CHECK=1
HERE=$(cd "$(dirname "$0")" && pwd)
RT=${DEPLOY_ROOT:-}
SSHBIN=${DEPLOY_SSH:-ssh}
rsh() { "$SSHBIN" -n -o ConnectTimeout=15 "$HOST" "$1"; }
CHANGES=()
say() { echo "[$HOST] $*"; }
die() { echo "[$HOST] ERROR: $*" >&2; exit 1; }
# put SRC DEST MODE : prints nothing; sets PUT_CHANGED=1 when DEST was (or would be) replaced
put() {
  local src=$1 dest=$2 mode=$3 want have tmp got
  want=$(sha256sum "$src" | cut -d' ' -f1); PUT_CHANGED=0
  have=$(rsh "sudo -n sha256sum '$RT$dest' 2>/dev/null | cut -d' ' -f1" || true)
  if [ "$want" = "$have" ]; then say "unchanged  $dest"; return 0; fi
  PUT_CHANGED=1; CHANGES+=("$dest")
  if [ "$CHECK" = 1 ]; then say "would install $dest (${have:-absent} -> ${want:0:12})"; return 0; fi
  tmp="$RT$dest.new.$$"
  "$SSHBIN" -o ConnectTimeout=15 "$HOST" "sudo -n sh -c 'mkdir -p \"\$(dirname \"$tmp\")\" && cat > \"$tmp\"'" < "$src" || { rsh "sudo -n rm -f '$tmp'" || true; die "upload of $dest failed"; }
  got=$(rsh "sudo -n sha256sum '$tmp' | cut -d' ' -f1" || true)
  if [ "$got" != "$want" ]; then rsh "sudo -n rm -f '$tmp'" || true; die "sha256 mismatch after upload of $dest (got ${got:-none}, want ${want:0:12}); nothing was replaced"; fi
  rsh "sudo -n chmod $mode '$tmp' && sudo -n mv -f '$tmp' '$RT$dest'" || die "could not move $dest into place"
  say "installed  $dest (${have:-absent} -> ${want:0:12})"
}
put "$HERE/hl7_listen.py" /opt/ot-vitals-hl7/hl7_listen.py 0755; L_CH=$PUT_CHANGED
put "$HERE/ot-vitals-hl7.service" /etc/systemd/system/ot-vitals-hl7.service 0644; U_CH=$PUT_CHANGED
NET_CH=0
if [ "$HOST" = pi ]; then
  put "$HERE/05-ot3-monitor.network" /etc/systemd/network/05-ot3-monitor.network 0644; NET_CH=$PUT_CHANGED
else
  out=$("$SSHBIN" -o ConnectTimeout=15 "$HOST" "sudo -n env CHECK=$CHECK sh -s" < "$HERE/orbox3-nmcli.sh") || die "orbox3-nmcli.sh failed: $out"
  echo "$out" | sed "s/^/[$HOST] /"
  case "$out" in *"no change"*) ;; *) CHANGES+=("nmcli ot3-monitor");; esac
fi
if [ "$CHECK" = 1 ]; then
  if [ ${#CHANGES[@]} -eq 0 ]; then say "no change"; else say "check: ${#CHANGES[@]} change(s) would be made: ${CHANGES[*]}"; fi
  exit 0
fi
if [ "$U_CH" = 1 ]; then rsh "sudo -n systemctl daemon-reload"; fi
if [ "$HOST" = pi ] && [ "$NET_CH" = 1 ]; then rsh "sudo -n networkctl reload"; say "networkd reloaded"; fi
if [ "$L_CH" = 1 ] || [ "$U_CH" = 1 ]; then
  rsh "sudo -n systemctl enable ot-vitals-hl7.service && sudo -n systemctl restart ot-vitals-hl7.service"; say "service enabled and restarted"
else
  rsh "sudo -n systemctl is-enabled --quiet ot-vitals-hl7.service || sudo -n systemctl enable ot-vitals-hl7.service; sudo -n systemctl is-active --quiet ot-vitals-hl7.service || sudo -n systemctl start ot-vitals-hl7.service"
  say "listener/unit unchanged: service not restarted"
fi
[ ${#CHANGES[@]} -eq 0 ] && say "no change" || say "changed: ${CHANGES[*]}"
rsh "systemctl is-active ot-vitals-hl7.service; ip -4 -br addr | grep 192.168.50 || echo 'no 192.168.50.x address yet'" | sed "s/^/[$HOST] /" || true
