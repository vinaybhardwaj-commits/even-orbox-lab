#!/usr/bin/env python3
"""usage: menu_load.py <menu.json> [extra cmd ...] -- send a menu in 200-byte chunks; run inside tools/logger_guard.sh."""
import sys, time, json, serial
raw = json.dumps(json.load(open(sys.argv[1])), separators=(',', ':'), ensure_ascii=False).encode()
s = serial.Serial(); s.port = '/dev/ttyACM0'; s.baudrate = 115200; s.dtr = False; s.rts = False; s.timeout = 0.05
s.open(); time.sleep(0.3); s.read(8192)
def send(line):
    s.write(line + b'\n'); t = time.time() + 0.6; out = b''
    while time.time() < t:
        out += s.read(4096)
    sys.stdout.write(out.decode(errors='replace'))
send(f"menu load {len(raw)}".encode())
for i in range(0, len(raw), 200):
    send(b"menu c " + raw[i:i+200])
send(b"menu end")
for c in sys.argv[2:]: send(c.encode())
