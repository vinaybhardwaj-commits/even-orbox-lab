#!/usr/bin/env bash
# wifi-5ghz-first.sh [--dry-run] [CONF] : OPTIONAL, off by default (install-pi.sh
# --wifi-5ghz-first). Edits the EXISTING on-host wpa_supplicant file
# (default /etc/wpa_supplicant/wlan0-custom.conf); no credentials live in this repo.
# Picks the network block whose ssid= matches OT3_WIFI_SSID_MATCH (default EHRC,
# case-insensitive; exactly one block must match, else exit 1). That block is left
# unchanged (the 2.4 GHz fallback, keeps its priority). A copy is INSERTED right
# before it with "freq_list=5180 5200 5220 5240" and priority = (max priority in
# the file)+1. Idempotent: does nothing if freq_list is present. A timestamped
# backup is kept next to the file. The file and the SSID are never printed.
set -eu
DRY=0
[[ ${1:-} == --dry-run ]] && { DRY=1; shift; }
CONF=${1:-/etc/wpa_supplicant/wlan0-custom.conf}
if ((DRY)); then
  echo "[dry-run] back up $CONF; find the single network block whose ssid matches OT3_WIFI_SSID_MATCH (default EHRC);"
  echo "[dry-run] insert before it a copy with freq_list=5180 5200 5220 5240 and priority=max+1; original block unchanged; wpa_cli -i wlan0 reconfigure"
  exit 0
fi
[[ -f $CONF ]] || { echo "wifi-5ghz-first: $CONF not found; nothing to do" >&2; exit 1; }
if grep -q '^[[:space:]]*freq_list=' "$CONF"; then
  echo "wifi-5ghz-first: freq_list already present in $CONF; unchanged"
  exit 0
fi
SSID_MATCH=${OT3_WIFI_SSID_MATCH:-EHRC}
export SSID_MATCH
n=$(awk '
  BEGIN { m = tolower(ENVIRON["SSID_MATCH"]) }
  /^[[:space:]]*network=\{/ { inblk=1; hit=0 }
  inblk && /^[[:space:]]*ssid=/ { l=tolower($0); sub(/^[^=]*=/, "", l); if (index(l, m)) hit=1 }
  inblk && /^[[:space:]]*\}/ { if (hit) c++; inblk=0 }
  END { print c+0 }
' "$CONF")
[[ $n -eq 1 ]] || { echo "wifi-5ghz-first: $n network blocks match the SSID filter (need exactly 1); unchanged" >&2; exit 1; }
cp -p "$CONF" "$CONF.ot3-bak-$(date +%Y%m%d%H%M%S)"
tmp=$(mktemp)
awk '
  BEGIN { m = tolower(ENVIRON["SSID_MATCH"]) }
  { line[NR] = $0 }
  /^[[:space:]]*priority=/ { p=$0; sub(/^[^=]*=/, "", p); if (p+0 > maxp) maxp = p+0 }
  END {
    inb=0
    for (i=1; i<=NR; i++) {
      if (line[i] ~ /^[[:space:]]*network=\{/) { inb=1; start=i; hit=0 }
      if (inb && line[i] ~ /^[[:space:]]*ssid=/) { l=tolower(line[i]); sub(/^[^=]*=/, "", l); if (index(l, m)) hit=1 }
      if (inb && line[i] ~ /^[[:space:]]*\}/) { inb=0; if (hit) { s=start; e=i } }
    }
    for (i=1; i<=NR; i++) {
      if (i == s) {
        for (j=s; j<e; j++) { if (line[j] ~ /^[[:space:]]*priority=/) continue; print line[j] }
        print "\tfreq_list=5180 5200 5220 5240"; print "\tpriority=" (maxp+1); print line[e]
      }
      print line[i]
    }
  }
' "$CONF" >"$tmp"
cat "$tmp" >"$CONF"
rm -f "$tmp"
wpa_cli -i wlan0 reconfigure >/dev/null 2>&1 || true
echo "wifi-5ghz-first: updated $CONF"
