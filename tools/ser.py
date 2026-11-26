#!/usr/bin/env python3
"""usage: ser.py <seconds> [cmd ...]  -- open port without toggling DTR/RTS, send commands (1 s apart), print output.
Run inside tools/logger_guard.sh. Secrets are never printed by firmware."""
import sys, time, serial
secs = float(sys.argv[1]); cmds = sys.argv[2:]
s = serial.Serial(); import os; s.port = os.environ.get('KNOB_PORT', '/dev/serial/by-id/usb-Espressif_USB_JTAG_serial_debug_unit_44:BD:8D:71:D5:9C-if00'); s.baudrate = 115200; s.dtr = False; s.rts = False; s.timeout = 0.1
s.open()
end = time.time() + secs; nxt = time.time() + 0.5; buf = b''
while time.time() < end:
    if cmds and time.time() >= nxt:
        c = cmds.pop(0); s.write((c + '\n').encode()); nxt = time.time() + 1.2
    d = s.read(4096)
    if d: sys.stdout.write(d.decode(errors='replace')); sys.stdout.flush()
s.close()
