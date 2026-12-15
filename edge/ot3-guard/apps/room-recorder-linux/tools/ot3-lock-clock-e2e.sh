#!/bin/bash
# OT3 fix F3 + F5 end to end, synthetic devices. Inside the build container, cwd = package root (see ot3-reopen-e2e.sh).
set -u
BIN=$(swift build -Xswiftc -DTAPE_TEST_HOOKS --show-bin-path)/room-recorder
W=$(mktemp -d); fail=0
dev='[{"stable_name":"hw:CARD=Device_1,DEV=0","usbid":"0d8c:0134","port":"3-6","channels":1},{"stable_name":"hw:CARD=Device,DEV=0","usbid":"0d8c:0134","port":"3-4","channels":1}]'
# F3: no device at all -> the clock thread has still read the clock before the process gives up (exit 3).
d=$W/nodev; mkdir -p $d; echo '[]' > $d/dev.json; echo '{"device_uid":"usb:0d8c:0134@3-4"}' > $d/config.json
$BIN record --device-config $d/config.json --tape $d/tape --wait-for-device 2 --test-synthetic-devices $d/dev.json > $d/out 2> $d/err; rc=$?
echo "F3 device absent: rc=$rc"; grep -E '^room-recorder: clock' $d/err
grep -q '^room-recorder: clock ' $d/err && [ $rc = 3 ] && echo "PASS F3: a clock reading exists with the device absent" || { echo "FAIL F3"; fail=1; }
# F3: with a device, the reading lands in capture-device.json (read before the status file existed, then re-recorded).
d=$W/dev; mkdir -p $d; echo "$dev" > $d/dev.json; echo '{"device_uid":"usb:0d8c:0134@3-4"}' > $d/config.json
$BIN record --device-config $d/config.json --tape $d/tape --seconds 2 --test-synthetic-devices $d/dev.json > $d/out 2> $d/err; echo "with device rc=$?"
grep -E 'clock_synced|clock_check|checked_at' $d/capture-device.json
grep -q clock_check $d/capture-device.json && echo "PASS F3: clock fields in capture-device.json" || { echo "FAIL F3 json"; fail=1; }
# F5: re-pin re-exec keeps tape.lock.
d=$W/repin; mkdir -p $d; echo "$dev" > $d/dev.json; echo '{"device_uid":"usb:0d8c:0134@3-4"}' > $d/config.json
$BIN record --device-config $d/config.json --tape $d/tape --test-synthetic-devices $d/dev.json > $d/out 2> $d/err &
pid=$!
sleep 2
before=$(stat -c %i $d/tape/tape.lock); n_before=$(ls -l /proc/$pid/fd | grep -c tape.lock)
echo '{"device_uid":"usb:0d8c:0134@3-6"}' > $d/config.json
for i in $(seq 1 40); do grep -q 're-executing' $d/err && break; sleep 0.25; done
# poll the lock from outside while the old image closes and the new one starts
held=0; total=0
for i in $(seq 1 60); do total=$((total+1)); flock -n $d/tape/tape.lock true 2>/dev/null || held=$((held+1)); sleep 0.05; done
sleep 1
n_after=$(ls -l /proc/$pid/fd | grep -c tape.lock)
echo "same pid alive: $(kill -0 $pid 2>/dev/null && echo yes || echo NO); tape.lock fds before=$n_before after=$n_after; lock refused from outside $held/$total polls"
grep -E 're-executing|RE-PIN|starting' $d/err | head -5
[ "$held" = "$total" ] && [ "$n_after" = 1 ] && echo "PASS F5: lock held on every poll across the re-exec, one descriptor" || { echo "FAIL F5"; fail=1; }
grep -q 'TAPE LOCKED' $d/err && { echo "FAIL F5: new image reported TAPE LOCKED"; fail=1; }
kill -TERM $pid; wait $pid; echo "repin rc=$?"
echo "fail=$fail"; exit $fail
