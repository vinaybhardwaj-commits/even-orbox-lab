#!/bin/bash
# OT3 fix F1 end to end, synthetic devices, no sound card. Run inside the build container (cwd = the package root):
#   docker run --rm -v $PWD:/w -w /w eta-r20-build:latest tools/ot3-reopen-e2e.sh
# S1: an @3-4 recorder loses both mics for 1.5 s; they come back with the card ids swapped. It must follow the PORT.
# S2: only the other port's mic comes back (under the old name). It must NOT reopen it.
set -u
swift build -Xswiftc -DTAPE_TEST_HOOKS --product room-recorder 2>&1 | grep -E "error|Build" | tail -2
BIN=$(swift build -Xswiftc -DTAPE_TEST_HOOKS --show-bin-path)/room-recorder
W=$(mktemp -d); fail=0
orig='[{"stable_name":"hw:CARD=Device_1,DEV=0","usbid":"0d8c:0134","port":"3-6","channels":1},{"stable_name":"hw:CARD=Device,DEV=0","usbid":"0d8c:0134","port":"3-4","channels":1}]'
swapped='[{"stable_name":"hw:CARD=Device,DEV=0","usbid":"0d8c:0134","port":"3-6","channels":1},{"stable_name":"hw:CARD=Device_1,DEV=0","usbid":"0d8c:0134","port":"3-4","channels":1}]'
only36='[{"stable_name":"hw:CARD=Device,DEV=0","usbid":"0d8c:0134","port":"3-6","channels":1}]'
run() {  # run NAME AFTER-JSON SECONDS
    local d=$W/$1; mkdir -p $d; echo "$orig" > $d/dev.json
    echo '{"device_uid":"usb:0d8c:0134@3-4"}' > $d/config.json
    $BIN record --device-config $d/config.json --tape $d/tape --wait-for-device 1 --test-synthetic-devices $d/dev.json > $d/out.json 2> $d/err.txt &
    local pid=$!
    sleep 2; echo '[]' > $d/dev.json; sleep 1.5; echo "$2" > $d/dev.json; sleep "$3"
    kill -TERM $pid; wait $pid; echo "$1 rc=$?" >> $W/rc.txt
}
run s1 "$swapped" 4
run s2 "$only36" 4
cat $W/rc.txt
echo "--- S1 outages"; grep -A6 '"outages"' $W/s1/out.json | grep -E 'device|reopen'
echo "--- S1 pinned at start / after"; grep -m1 '"name"' $W/s1/out.json
grep -q 'now answers to hw:CARD=Device_1,DEV=0 (was hw:CARD=Device,DEV=0)' $W/s1/out.json && echo "PASS S1: followed port 3-4 to Device_1" || { echo "FAIL S1"; fail=1; }
grep -q 'device reopened at capture frame' $W/s1/out.json || { echo "FAIL S1: no reopen"; fail=1; }
echo "--- S2 outages"; grep -A6 '"outages"' $W/s2/out.json | grep -E 'device|reopen'
if grep -q 'device reopened at capture frame' $W/s2/out.json; then echo "FAIL S2: reopened the other port's mic"; fail=1; else echo "PASS S2: never reopened the 3-6 mic"; fi
grep -q 'no capture card on usb:0d8c:0134@3-4 is listed' $W/s2/out.json && echo "PASS S2: reported absent" || { echo "FAIL S2: absent not reported"; fail=1; }
grep -q 'now answers to hw:CARD=Device_1,DEV=0 (was hw:CARD=Device,DEV=0)' $W/s1/err.txt && echo "PASS S1: rename journalled immediately" || { echo "FAIL S1: rename not in the journal"; fail=1; }
grep -q '"alsa_name" *: *"hw:CARD=Device_1,DEV=0"' $W/s1/capture-device.json && echo "PASS S1: capture-device.json alsa_name rewritten" || { echo "FAIL S1: capture-device.json alsa_name stale"; fail=1; }
echo "fail=$fail"; exit $fail
