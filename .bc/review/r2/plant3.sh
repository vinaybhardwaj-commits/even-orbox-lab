#!/bin/bash
# Third look: three faults of my own, one at a time, through the whole run.sh of the new head. usage: plant3.sh <checkout> <work folder>
SRC=$1; W=$2; export AJ=${AJ:-/home/claude/fw-deps/ArduinoJson/src}; unset LVGL
run() {   # name, python code that changes s (net.h)
  D=$W/$1; rm -rf "$D"; mkdir -p "$D"; cp -r "$SRC"/knob "$SRC"/ref "$SRC"/tools "$D"/
  python3 - "$D/knob/net.h" "$2" <<'PY' || { echo "$1: not applied"; return; }
import sys
p, code = sys.argv[1:]; s = open(p).read(); before = s
def rep(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a); s = s.replace(a, b)
exec(code); assert s != before; open(p, 'w').write(s)
PY
  sed -i "s#/tmp/knob-#$D/knob-#g" "$D/tools/host/run.sh"
  (cd "$D" && bash tools/host/run.sh > "$D/log.txt" 2>&1); rc=$?
  echo "$1: run.sh exit $rc; last lines: $(grep -E 'FAIL|pass,|orders:|violation|  [ 0-9]+x [A-Z]' "$D/log.txt" | tail -4 | cut -c1-110 | tr '\n' '|')"
  if ! grep -q 'runs with a violation' "$D/log.txt"; then   # an earlier programme stopped it: does the simulation see it too?
    (cd "$D/tools/host" && ./sim/build.sh sim.cpp "$D/knob-sim" > /dev/null 2>&1; "$D/knob-sim" orders > "$D/o.txt"; echo "   orders alone: exit $?"; NOSHORT=1 "$D/knob-sim" random 1 4000 real > "$D/r.txt"; echo "   random alone: exit $?, $(grep 'runs with' "$D/r.txt"), $(grep -E '  [ 0-9]+x [A-Z]' "$D/r.txt" | head -3 | tr -s ' ' | tr '\n' ';')")
  fi
}
run none "s += '\n'"
run late-ack-goes-to-the-entry-in-flight "rep('  uint32_t seq = doc[\"seq\"] | 0;\n  bool ok = doc[\"ok\"] | false, retry = doc[\"retry\"] | false;\n  String err = doc[\"error\"] | \"\";\n  if (out.kind == \'E\'', '  uint32_t seq = out.kind == \'E\' ? out.seq : (uint32_t)(doc[\"seq\"] | 0);\n  bool ok = doc[\"ok\"] | false, retry = doc[\"retry\"] | false;\n  String err = doc[\"error\"] | \"\";\n  if (out.kind == \'E\'')"
run retry-of-a-cancelled-entry-drops-both "rep('    book.retried(seq, millis());\n    Serial.printf(\"ACK seq=%u retry', '    book.retried(seq, millis());\n    if (undoWaits(seq)) { Q.remove(seq); dropCancel(seq); book.forget(seq); cancelledHere(seq); }\n    Serial.printf(\"ACK seq=%u retry')"
run minutes-ago-counted-twice "rep('(nowMs() - (int64_t)e.t_offset_min * 60000)', '(nowMs() - (int64_t)e.t_offset_min * 120000)')"
