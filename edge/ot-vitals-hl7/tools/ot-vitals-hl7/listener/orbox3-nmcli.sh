#!/bin/sh
# orbox3 only: the direct cable to the monitor is NetworkManager connection `ot3-monitor` on enp2s0 (192.168.50.1/24, never default, no gateway/DNS, autoconnect).
# Idempotent and non-disruptive: an already-correct connection is left alone (no `con up`, so the live TCP session survives).
#   CHECK=1 sh orbox3-nmcli.sh   -> only report what would change.
set -eu
CON=ot3-monitor
want() { printf '%s\n' manual 192.168.50.1/24 yes disabled yes enp2s0 "" ""; }
say() { echo "$CON: $*"; }
if ! nmcli -t -f NAME con show | grep -qx "$CON"; then
  if [ "${CHECK:-0}" = 1 ]; then say "would add"; exit 0; fi
  nmcli con add type ethernet ifname enp2s0 con-name "$CON" ipv4.method manual ipv4.addresses 192.168.50.1/24 \
    ipv4.never-default yes ipv6.method disabled connection.autoconnect yes >/dev/null
  say "added (activates when the cable has carrier)"; exit 0
fi
have=$(nmcli -g ipv4.method,ipv4.addresses,ipv4.never-default,ipv6.method,connection.autoconnect,connection.interface-name,ipv4.gateway,ipv4.dns con show "$CON")
if [ "$have" = "$(want)" ]; then say "no change"; exit 0; fi
if [ "${CHECK:-0}" = 1 ]; then say "would modify (differs from the expected profile)"; exit 0; fi
nmcli con modify "$CON" ifname enp2s0 ipv4.method manual ipv4.addresses 192.168.50.1/24 ipv4.never-default yes ipv4.gateway "" ipv4.dns "" ipv6.method disabled connection.autoconnect yes
if nmcli -t -f NAME con show --active | grep -qx "$CON"; then
  say "modified; NOT re-applied because it is active. In a quiet window (no case) run: nmcli device reapply enp2s0"
else
  say "modified (inactive: takes effect when it next comes up)"
fi
