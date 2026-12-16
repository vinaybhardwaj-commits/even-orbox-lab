#!/usr/bin/env python3
"""Knob serial tool for orb2 (pyserial from the venv). Finds the knob only by its by-id path (MAC 44:BD:8D:71:D5:9C).
  knob-serial.py config [--ca-file F]   KEY=VALUE lines on STDIN -> `set KEY VALUE`; prints only "<key> set" / "<key> FAILED: <plain line>". Nothing echoed or logged.
  knob-serial.py cmd "<text>" [secs]    sends one command line, prints the knob's lines for secs (default 4)."""
import glob, os, sys, time, re
import serial
MAC = os.environ.get("KNOB_MAC", "44:BD:8D:71:D5:9C")
KEY = re.compile(r"^(wifi_ssid_[1-4]|wifi_psk_[1-4]|gw_url_[12]|gw_mode_[12]|gw_net_[12]|device|token|case)$")

def find():
    """The knob is found by its USB serial number (the MAC), never by a port name alone. Linux by-id first, then pyserial's port list (macOS)."""
    c = glob.glob(f"/dev/serial/by-id/*Espressif*{MAC}*")
    if c: return os.path.realpath(c[0])
    from serial.tools import list_ports
    m = [p.device for p in list_ports.comports() if (p.serial_number or "").upper() == MAC.upper()]
    if not m:
        sys.exit(f"knob ({MAC}) not found on any USB serial port")
    return m[0]

def open_port():
    """Opens the knob port; retries up to 3 times, 2 s apart, when it is busy or has just reset (the port is looked up again each time)."""
    last = None
    for _ in range(3):
        try:
            s = serial.Serial(); s.port = find(); s.baudrate = 115200; s.timeout = 0.05; s.dtr = False; s.rts = False; s.open()
            return s
        except (serial.SerialException, OSError) as e:
            last = e; time.sleep(2)
    sys.exit(f"could not open the knob port after 3 tries: {last}")

class Rd:
    def __init__(s, ser): s.ser = ser; s.buf = b""
    def lines(s, secs):
        end = time.time() + secs
        while time.time() < end:
            d = s.ser.read(4096)
            if d:
                s.buf += d
                while b"\n" in s.buf:
                    l, s.buf = s.buf.split(b"\n", 1)
                    yield l.decode("utf8", "replace").rstrip("\r")
    def wait(s, rx, secs):
        for l in s.lines(secs):
            if re.search(rx, l): return l
        return None

def send(ser, t): ser.write((t + "\n").encode()); ser.flush()

def main():
    a = sys.argv[1:]
    if not a: sys.exit(__doc__)
    ser = open_port(); rd = Rd(ser)
    if a[0] == "cmd":
        send(ser, a[1])
        for l in rd.lines(float(a[2]) if len(a) > 2 else 4): print(l)
        return
    if a[0] == "config":
        todo = []
        for raw in sys.stdin.read().split("\n"):
            line = raw.rstrip("\r")
            if not line.strip() or line.strip().startswith("#"): continue
            i = line.find("=")
            k = line[:i].strip() if i >= 0 else ""
            if not KEY.match(k): print("a line was skipped: not KEY=VALUE with a known key"); continue
            todo.append((k, line[i + 1:]))
        alive = False
        for _ in range(20):
            send(ser, ""); send(ser, "cfg")
            if rd.wait(r"^cfg name:", 1.5): alive = True; break
        if not alive: print("the knob did not answer"); sys.exit(1)
        time.sleep(0.2); bad = 0
        for k, v in todo:
            send(ser, f"set {k} {v}")
            r = rd.wait(rf"^{k} set$|^set [a-z_]+:", 5)
            if r == f"{k} set": print(f"{k} set")
            else: bad += 1; print(f"{k} FAILED" + (": " + re.sub(r"^set [a-z_]+: ", "", r) if r else " (no answer)"))
        if "--ca-file" in a:
            send(ser, "set ca"); rd.wait(r"^ca: send PEM", 4)
            for l in open(a[a.index("--ca-file") + 1]).read().split("\n"):
                if l.strip(): send(ser, l.strip()); time.sleep(0.015)
            send(ser, ".")
            if rd.wait(r"^ca set", 4): print("ca set")
            else: bad += 1; print("ca FAILED (no answer)")
        sys.exit(1 if bad else 0)
    sys.exit(__doc__)
main()
