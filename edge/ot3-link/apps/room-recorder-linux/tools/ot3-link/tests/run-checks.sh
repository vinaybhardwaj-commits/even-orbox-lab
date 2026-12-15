#!/usr/bin/env bash
# Local verification (run on t4, touches nothing on the system):
# Local checks: lint, systemd-analyze verify on copies, pytest, installer dry-runs,
# and a no-routing-or-NAT grep. Usage: tests/run-checks.sh
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$HERE" || exit 1
bad=0
step() { printf '\n== %s\n' "$*"; }
chk() { "$@" || { echo "FAILED: $*"; bad=1; }; }

step shellcheck
chk shellcheck -x ./*.sh orb3/*.sh pi/*.sh lib/*.sh tests/*.sh

step "systemd-analyze verify (copies with stub binaries)"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/lib" "$T/bin" "$T/units"
for f in orb3/*.sh pi/*.sh common/*.py; do cp "$f" "$T/lib/"; done
chmod +x "$T/lib/"*
printf '#!/bin/sh\n' >"$T/bin/python3"
chmod +x "$T/bin/"*
for u in orb3/*.service common/*.service common/*.timer pi/*.service pi/*.timer; do
  sed -e "s#/usr/local/lib/ot3-link#$T/lib#g" \
    -e "s#/usr/bin/python3#$T/bin/python3#g" \
    -e "s#EnvironmentFile=/etc/ot3-link/health.env#EnvironmentFile=-/etc/ot3-link/health.env#" \
    "$u" >"$T/units/$(basename "$u")"
done
# bluetooth.service may not exist on the checking host; stub it
printf '[Service]\nExecStart=/bin/true\n' >"$T/units/bluetooth.service"
chk systemd-analyze verify "$T"/units/ot3-*.service "$T"/units/ot3-*.timer

step watchdog-logic
chk tests/test-watchdog.sh

step pair-logic
chk tests/test-pair.sh

step connect-logic
chk tests/test-connect.sh

step lib-logic
chk tests/test-lib.sh

step pytest
chk python3 -B -m pytest -q -p no:cacheprovider tests

step "installer dry-runs"
for s in install-orb3.sh uninstall-orb3.sh; do
  chk env OT3_HOSTNAME_OVERRIDE=orbox3 OT3_ARCH_OVERRIDE=x86_64 ./"$s" --dry-run >"$T/$s.out"
  grep -q '^\[dry-run\]' "$T/$s.out" || { echo "no dry-run actions in $s"; bad=1; }
done
chk env OT3_HOSTNAME_OVERRIDE=pi OT3_ARCH_OVERRIDE=aarch64 ./install-pi.sh --dry-run --wifi-5ghz-first NAP_MAC=AA:BB:CC:DD:EE:FF >"$T/install-pi.sh.out"
grep -q "makestep" "$T/install-pi.sh.out" || { echo "no makestep action"; bad=1; }
chk env OT3_HOSTNAME_OVERRIDE=pi OT3_ARCH_OVERRIDE=aarch64 ./uninstall-pi.sh --dry-run >"$T/uninstall-pi.sh.out"
for s in install-pi.sh uninstall-pi.sh; do
  grep -q '^\[dry-run\]' "$T/$s.out" || { echo "no dry-run actions in $s"; bad=1; }
done
if grep -Eq 'systemctl (start|enable --now|restart).*ot3-pan-(connect|watchdog)' "$T/install-pi.sh.out"; then
  echo "install-pi.sh dry-run starts ot3-pan-connect/watchdog (must be enable only)"; bad=1
fi
for s in install-pi.sh install-orb3.sh; do
  f="$T/$s.out"
  [[ $s == install-orb3.sh ]] && env OT3_HOSTNAME_OVERRIDE=orbox3 OT3_ARCH_OVERRIDE=x86_64 ./install-orb3.sh --dry-run >"$f"
  u=$(grep -n '^\[dry-run\] rfkill unblock bluetooth' "$f" | head -1 | cut -d: -f1)
  w=$(grep -n '^\[dry-run\] bluetoothctl power on' "$f" | head -1 | cut -d: -f1)
  [[ -n $u && -n $w && $u -lt $w ]] || { echo "$s dry-run lacks rfkill unblock before power on"; bad=1; }
  grep -q 'AutoEnable=true' "$f" || { echo "$s dry-run lacks AutoEnable step"; bad=1; }
done
step "AutoEnable edit (synthetic main.conf)"
mc="$T/main.conf"
printf '[General]\nName = x\n#AutoEnable=false\n\n[Policy]\n# AutoEnable defines option to enable or disable the default adapter\n#ReconnectAttempts=7\n#AutoEnable=false\nResumeDelay=1\n\n[AdvMon]\nA=1\n' >"$mc"
cp "$mc" "$mc.orig"
ae() { env OT3_BT_MAIN_CONF="$mc" bash -c '. lib/ot3-install-lib.sh; bt_autoenable' >/dev/null; }
ae
[[ $(grep -c '^AutoEnable=true$' "$mc") -eq 1 ]] || { echo "AutoEnable not set once"; bad=1; }
[[ $(grep -c AutoEnable "$mc") -eq 3 ]] || { echo "AutoEnable edit touched other lines (expected two comments kept + 1 new)"; bad=1; }
diff <(grep -v AutoEnable "$mc") <(grep -v AutoEnable "$mc.orig") >/dev/null || { echo "AutoEnable edit changed other keys"; bad=1; }
cmp -s "$mc.ot3-bak" "$mc.orig" || { echo "main.conf backup missing/wrong"; bad=1; }
cp "$mc" "$mc.after1"; ae; cmp -s "$mc" "$mc.after1" || { echo "AutoEnable edit not idempotent"; bad=1; }
[[ $(grep -c '^# AutoEnable defines' "$mc.orig") -eq 1 && $(grep -c '^# AutoEnable defines' "$mc") -eq 1 ]] || { echo "AutoEnable explanatory comment not kept"; bad=1; }
rm -f "$mc.ot3-bak"
# [Policy] present but without the key, as the last section and as a middle one
printf '[General]\nName = z\n\n[Policy]\nResumeDelay=1\n\n[AdvMon]\nA=1\n' >"$mc"; ae
[[ $(grep -c -e '^\[Policy\]$' "$mc") -eq 1 && $(grep -c '^AutoEnable=true$' "$mc") -eq 1 ]] || { echo "[Policy]-without-key: duplicated section or key missing (middle)"; bad=1; }
awk '/^\[/{s=$0} /^AutoEnable=true$/{ok=(s=="[Policy]")} END{exit !ok}' "$mc" || { echo "AutoEnable not inside [Policy] (middle)"; bad=1; }
printf '[General]\nName = z\n\n[Policy]\nResumeDelay=1\n' >"$mc"; ae
[[ $(grep -c -e '^\[Policy\]$' "$mc") -eq 1 && $(grep -c '^AutoEnable=true$' "$mc") -eq 1 ]] || { echo "[Policy]-without-key: duplicated section or key missing (last)"; bad=1; }
# dry-run on an existing main.conf: byte-identical, no backup
printf '[General]\nName = z\n\n[Policy]\n#AutoEnable=false\n' >"$mc"; rm -f "$mc.ot3-bak"; cp "$mc" "$mc.pre"
env OT3_BT_MAIN_CONF="$mc" bash -c '. lib/ot3-install-lib.sh; DRY_RUN=1; bt_autoenable' >/dev/null
cmp -s "$mc" "$mc.pre" || { echo "AutoEnable dry-run modified main.conf"; bad=1; }
[[ ! -e $mc.ot3-bak ]] || { echo "AutoEnable dry-run created a backup"; bad=1; }
printf '[General]\nName = y\n' >"$mc"; ae
[[ $(grep -c -e '^\[Policy\]$' -e '^AutoEnable=true$' "$mc") -eq 2 ]] || { echo "AutoEnable section not appended"; bad=1; }
step "stand-in guard"
SI="$T/si.out"
for H in UbuntuYoga Asus-Ubuntu; do
  lh=$(echo "$H" | tr '[:upper:]' '[:lower:]')
  chk env OT3_HOSTNAME_OVERRIDE=$H OT3_ARCH_OVERRIDE=x86_64 ./install-orb3.sh --dry-run --stand-in=$H >"$SI"
  grep -q "STAND-IN for orbox3 on $lh" "$SI" || { echo "no stand-in action ($H)"; bad=1; }
  grep -q '/etc/ot3-link/STAND-IN' "$SI" || { echo "no STAND-IN marker write ($H)"; bad=1; }
  chk env OT3_HOSTNAME_OVERRIDE=$H OT3_ARCH_OVERRIDE=x86_64 ./uninstall-orb3.sh --dry-run --stand-in=$H >/dev/null
  if env OT3_HOSTNAME_OVERRIDE=$H OT3_ARCH_OVERRIDE=x86_64 ./install-orb3.sh --dry-run --stand-in=orbox3 >/dev/null 2>&1; then
    echo "stand-in naming another host accepted on $H"; bad=1
  fi
  if env OT3_HOSTNAME_OVERRIDE=$H OT3_ARCH_OVERRIDE=aarch64 ./install-orb3.sh --dry-run --stand-in=$H >/dev/null 2>&1; then
    echo "stand-in accepted on wrong arch ($H)"; bad=1
  fi
  if env OT3_HOSTNAME_OVERRIDE=$H OT3_ARCH_OVERRIDE=x86_64 ./install-orb3.sh --dry-run >/dev/null 2>&1; then
    echo "$H accepted WITHOUT --stand-in"; bad=1
  fi
done
for h in orbox3 pi someother; do
  for s in install-orb3.sh uninstall-orb3.sh; do
    if env OT3_HOSTNAME_OVERRIDE=$h OT3_ARCH_OVERRIDE=x86_64 ./$s --dry-run --stand-in=$h >/dev/null 2>&1; then
      echo "stand-in accepted on $h ($s)"; bad=1
    fi
  done
done
step "pi wifi step (synthetic 4-block conf, no real credentials)"
{
  printf 'ctrl_interface=x\n'
  printf 'network={\n\tssid="SYNTH-OTHER"\n\tpsk="synthetic1"\n}\n'
  printf 'network={\n\tssid="SYNTH-HOME"\n\tpsk="synthetic2"\n}\n'
  printf 'network={\n\tssid="synth-ehrc-wifi"\n\tpsk="synthetic3"\n\tpriority=10\n}\n'
  printf 'network={\n\tssid="SYNTH-FOURTH"\n\tpsk="synthetic4"\n\tpriority=8\n}\n'
} >"$T/w.conf"
cp "$T/w.conf" "$T/w.orig"
chk env OT3_WIFI_SSID_MATCH=EHRC pi/wifi-5ghz-first.sh "$T/w.conf" >/dev/null
if [[ $(grep -c 'network={' "$T/w.conf") -ne 5 || $(grep -c 'freq_list=' "$T/w.conf") -ne 1 ||
  $(grep -c 'priority=11$' "$T/w.conf") -ne 1 ]]; then echo "wifi edit wrong (counts)"; bad=1; fi
# the freq_list block must be the EHRC copy, placed before the unchanged original
awk '/network=\{/{b=""} {b=b $0 "\n"} /^\}/{ if (b ~ /freq_list=/ && b !~ /synthetic3/) f=1; if (b ~ /freq_list=/ && b ~ /priority=11/) ok++ } END{exit !(ok==1 && !f)}' "$T/w.conf" || { echo "freq_list not on the EHRC copy"; bad=1; }
# every original block still present byte-identical
python3 - "$T/w.orig" "$T/w.conf" <<'PY' || { echo "other blocks changed"; bad=1; }
import re, sys
o = open(sys.argv[1]).read()
n = open(sys.argv[2]).read()
blk = lambda t: re.findall(r"network=\{.*?\n\}\n", t, re.S)
nb = blk(n)
assert all(b in nb for b in blk(o)), "orig block missing"
assert sum("freq_list=" in b for b in nb) == 1
PY
cp "$T/w.conf" "$T/w.after1"
chk pi/wifi-5ghz-first.sh "$T/w.conf" >/dev/null
cmp -s "$T/w.conf" "$T/w.after1" || { echo "wifi step not idempotent"; bad=1; }
if OT3_WIFI_SSID_MATCH=NOSUCH pi/wifi-5ghz-first.sh "$T/w.orig" >/dev/null 2>&1; then echo "wifi step ran with 0 matches"; bad=1; fi
step "wrong-host refusal"
if ./install-orb3.sh --dry-run >/dev/null 2>&1; then
  h=$(hostname)
  [[ ${h,,} == orbox3 ]] || { echo "install-orb3 did not refuse on $(hostname)"; bad=1; }
fi
if ./install-pi.sh >/dev/null 2>&1; then echo "install-pi did not refuse"; bad=1; fi
./pair.sh AA:BB:CC:DD:EE:FF --dry-run >/dev/null || bad=1

step "no routing/NAT in non-comment lines"
if grep -nEi 'ip_forward|masquerade|iptables|nft |ip route|ip rule|net\.ipv4' orb3/*.sh orb3/*.service orb3/*.conf pi/*.sh pi/*.service lib/*.sh install-*.sh | grep -Ev '^[^:]+:[0-9]+:\s*#'; then
  echo "routing/NAT token found"; bad=1
fi
((bad == 0)) && echo "ALL CHECKS PASSED" || echo "SOME CHECKS FAILED"
exit "$bad"
