#!/bin/bash
# D5 + F7 container check (t4, systemd PID1, no sound cards, never a real host). base = 2851c024, head = the fix tree.
set -uo pipefail
IMG=ot3mm-oref-systemd; BINS=/tmp/ot3fix1/bins; OUT=/tmp/ot3fix1/u4out; mkdir -p $OUT
start() { # name srcdir
  docker run -d -t --rm --name $1 --cgroupns=private --cap-add SYS_ADMIN --security-opt writable-cgroups=true --security-opt apparmor=unconfined \
    --tmpfs /run --tmpfs /run/lock -e container=docker -v $2:/src:ro $IMG >/dev/null
  for _ in $(seq 1 30); do docker exec $1 bash -c 'systemctl is-system-running 2>/dev/null | grep -qE "running|degraded"' && break; sleep 1; done
  docker exec $1 mkdir -p /opt/bins; docker cp $BINS/room-recorder $1:/opt/bins/; docker cp $BINS/room-bench $1:/opt/bins/
  docker exec $1 touch /tmp/marker; sleep 1
}
manifest() { docker exec $1 bash -c 'find / -xdev \( -path /proc -o -path /sys -o -path /var/log -o -path /var/lib/apt -o -path /var/cache -o -path /var/lib/dpkg -o -path /tmp -o -path /run -o -path /var/lib/systemd -o -path /etc/ld.so.cache -o -path /root \) -prune -o -newer /tmp/marker -print 2>/dev/null | sort | while read -r p; do if [ -f "$p" ] && [ ! -L "$p" ]; then s=$(sha256sum "$p" | cut -c1-16); else s=-; fi; echo "$(stat -c "%a %U:%G %F" "$p") $s $p"; done' | sed -E 's#/var/backups/room-recorder/[0-9TZ:-]+#/var/backups/room-recorder/STAMP#'; }
mask() { sed -E 's/[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9:]{8}[^ ]*/TS/g; s#/var/backups/room-recorder/[0-9TZ:-]+#BACKUP#g' "$1"; }
start fix1-base /tmp/ot3fix1/base2/apps/room-recorder-linux
start fix1-head /tmp/ot3fix1/src
for c in base head; do docker exec fix1-$c /src/deploy/room-recorder-install.sh --bin-dir /opt/bins --defer-device > $OUT/$c-install.log 2>&1; echo "$c plain install rc=$?"; manifest fix1-$c > $OUT/$c-tree.txt; done
echo "--- D5 install output diff (masked):"; diff <(mask $OUT/base-install.log) <(mask $OUT/head-install.log) && echo "IDENTICAL"
echo "--- D5 tree diff ($(wc -l < $OUT/base-tree.txt) vs $(wc -l < $OUT/head-tree.txt) entries):"; diff $OUT/base-tree.txt $OUT/head-tree.txt && echo "IDENTICAL"
for c in base head; do docker exec fix1-$c /src/deploy/room-recorder-install.sh --bin-dir /opt/bins --defer-device > $OUT/$c-install2.log 2>&1; echo "$c rerun rc=$? $(grep 'changes this run' $OUT/$c-install2.log)"; done
echo "--- D5 plain --remove on a host that never had instances: output diff (masked)"
for c in base head; do docker exec fix1-$c /src/deploy/room-recorder-uninstall.sh --remove > $OUT/$c-remove.log 2>&1; echo "$c plain --remove rc=$?"; done
diff <(mask $OUT/base-remove.log) <(mask $OUT/head-remove.log) && echo "uninstall output IDENTICAL"
echo "=== head: reinstall, two instances, F7"
docker exec fix1-head /src/deploy/room-recorder-install.sh --bin-dir /opt/bins --defer-device > /dev/null 2>&1
docker exec fix1-head /src/deploy/room-recorder-install.sh --bin-dir /opt/bins --defer-device --instance ot3-ceiling --device-uid usb:0d8c:0134@3-4 > $OUT/i1.log 2>&1; echo "ot3-ceiling rc=$?"
docker exec fix1-head /src/deploy/room-recorder-install.sh --bin-dir /opt/bins --defer-device --instance ot3-floor --device-uid usb:0d8c:0134@3-6 > $OUT/i2.log 2>&1; echo "ot3-floor rc=$?"
docker exec fix1-head bash -c 'ls /etc/systemd/system | grep room'
docker exec fix1-head /src/deploy/room-recorder-uninstall.sh --remove > $OUT/un1.log 2>&1; echo "plain --remove with instances rc=$? (expect 2)"
docker exec fix1-head /src/deploy/room-recorder-uninstall.sh --remove --instance ot3-floor > /dev/null 2>&1
docker exec fix1-head /src/deploy/room-recorder-uninstall.sh --remove --instance ot3-ceiling > /dev/null 2>&1
docker exec fix1-head /src/deploy/room-recorder-uninstall.sh --remove > $OUT/un3.log 2>&1; echo "plain --remove after instances gone rc=$?"; grep removed $OUT/un3.log
echo "systemd units left matching room (expect none):"; docker exec fix1-head bash -c 'ls /etc/systemd/system | grep room; true'
docker stop fix1-base fix1-head >/dev/null
