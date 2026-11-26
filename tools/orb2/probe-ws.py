#!/usr/bin/env python3
"""Gateway probe, stdlib only. Strict TLS (Python default context: X509_STRICT) against a pinned CA, IP checked against the certificate SAN.
Usage: <token on stdin> | probe-ws.py <host> <port> <ca.crt> [device]    Prints only: TLS result, frame types, case count. Never prints the token."""
import base64, json, os, socket, ssl, struct, sys
host, port, ca = sys.argv[1], int(sys.argv[2]), sys.argv[3]; device = sys.argv[4] if len(sys.argv) > 4 else "knob1"
tok = sys.stdin.read().strip()
ctx = ssl.create_default_context(cafile=ca)
print("strict flag:", bool(ctx.verify_flags & ssl.VERIFY_X509_STRICT), "python", sys.version.split()[0])
raw = socket.create_connection((host, port), timeout=10)
try: s = ctx.wrap_socket(raw, server_hostname=host)
except ssl.SSLError as e: print("TLS FAILED:", e.reason or e); sys.exit(1)
print("TLS ok:", s.version(), "peer verified for", host)
key = base64.b64encode(os.urandom(16)).decode()
s.sendall(f"GET / HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
buf = b""
while b"\r\n\r\n" not in buf: buf += s.recv(4096)
head, buf = buf.split(b"\r\n\r\n", 1)
print("upgrade:", head.split(b"\r\n")[0].decode())
def send(obj):
    d = json.dumps(obj).encode(); m = os.urandom(4); n = len(d)
    hdr = bytes([0x81]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n)) + m
    s.sendall(hdr + bytes(b ^ m[i % 4] for i, b in enumerate(d)))
def need(n):
    global buf
    while len(buf) < n: buf += s.recv(4096)
def recv():
    global buf
    need(2); op = buf[0] & 15; n = buf[1] & 127; i = 2
    if n == 126: need(4); n = struct.unpack(">H", buf[2:4])[0]; i = 4
    need(i + n); data = buf[i:i + n]; buf = buf[i + n:]
    return op, data
s.settimeout(10)
send({"type": "hello", "device": device, "token": tok, "fw": "probe"})
op, d = recv()
f = json.loads(d) if op == 1 else {"type": f"op{op}"}
print("frame:", f.get("type"), "clock" if f.get("now") else "")
if f.get("type") != "welcome": sys.exit(2)
send({"type": "cases"}); op, d = recv(); f = json.loads(d)
print("frame:", f.get("type"), len(f.get("cases", [])), "cases")
