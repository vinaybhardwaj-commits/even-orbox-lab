#!/usr/bin/env python3
"""Read-only HL7/MLLP listener for the OT3 Mindray uMEC 120.
The monitor pushes ORU^R01 (IHE PCD-01) and ORU^R40 (PCD-04 alarms) to us; we log every message raw with our own
receipt time and return only the protocol ACK. Nothing is ever sent to change the monitor.
Output: $STATE_DIRECTORY/<IST date>/raw-<HH>.log (one file per hour); the file is chosen from the SAME timestamp that is written in the record.
Record header: `### <IST datetime> <epoch.ms> <KIND> ...`; KIND is LISTEN | CONNECT | MSG | PARTIAL | ERR | CLOSE.
Every CONNECT/MSG/PARTIAL/ERR/CLOSE line carries ` conn=<start-epoch>-<pid>-<n>` (<start-epoch>-<pid>-<n>: unique across restarts and across processes started in the same second). PARTIAL <bytes> = an incomplete frame still
buffered when the peer disconnected or we were stopped (its bytes follow). ` clock_unsynced` is appended when the system clock was not NTP-synced.
Clock: the listener never waits for it. It binds and accepts at once; a background thread polls NTPSynchronized (never on the write path), and every
record carries ` clock_unsynced` until the first poll says yes and while the system year is < 2026 (then also ` clock_badyear`). The parser treats
those timestamps as untrusted; a listener restart (a LISTEN record) is not a monitor boot."""
import itertools, os, signal, socket, subprocess, sys, threading, time

BIND = os.environ.get("HL7_BIND", "192.168.50.1")
PORT = int(os.environ.get("HL7_PORT", "2575"))
ROOT = os.environ.get("STATE_DIRECTORY", "/var/lib/ot-vitals-hl7")
NTP_CMD = os.environ.get("HL7_NTP_CMD", "timedatectl show -p NTPSynchronized")
MIN_YEAR = 2026
os.environ["TZ"] = "Asia/Kolkata"; time.tzset()
lock = threading.RLock()          # re-entrant: SIGTERM can arrive while the main thread is inside emit()
START = int(time.time())
PID = os.getpid()
_ids = itertools.count(1)
active = {}                       # conn id -> bytearray of the unfinished frame (for SIGTERM)
_ntp = {"ok": False}              # unsynced until the first poll says otherwise


def poll_ntp_once():
    """True/False from NTP_CMD (`timedatectl show -p NTPSynchronized`). A missing/odd tool counts as synced. Hard timeout kills the whole process group."""
    try:
        p = subprocess.Popen(NTP_CMD, shell=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, start_new_session=True)
        try: out = p.communicate(timeout=5)[0]
        except subprocess.TimeoutExpired:
            try: os.killpg(p.pid, signal.SIGKILL)
            except OSError: pass
            p.communicate(); return _ntp["ok"]                 # keep the last known state
        return "=no" not in out.strip().lower() if "=" in out else True
    except Exception: return True


def ntp_loop(interval=10.0):
    while True:
        _ntp["ok"] = poll_ntp_once(); time.sleep(interval)


def clock_tag(t):
    bad = time.localtime(t).tm_year < MIN_YEAR
    return (" clock_unsynced" if (bad or not _ntp["ok"]) else "") + (" clock_badyear" if bad else "")


def emit(rest, body="", t=None, lock_timeout=None):
    """Write one record. The file name and the record stamp come from the same t. Never runs a subprocess."""
    t = time.time() if t is None else t
    lt = time.localtime(t)
    d = os.path.join(ROOT, time.strftime("%Y-%m-%d", lt)); os.makedirs(d, exist_ok=True)
    s = "\n### %s %.3f %s%s\n%s" % (time.strftime("%F %T", lt), t, rest, clock_tag(t), body)
    got = lock.acquire(timeout=-1 if lock_timeout is None else lock_timeout)
    try:
        with open(os.path.join(d, "raw-%s.log" % time.strftime("%H", lt)), "a") as f: f.write(s)
    finally:
        if got: lock.release()


def make_ack(txt):
    f = txt.split("\r")[0].split("|"); mid = f[9] if len(f) > 9 else ""
    return "MSH|^~\\&|ORB3|EHRC|||%s||ACK|%s|P|2.6\rMSA|AA|%s\r" % (time.strftime("%Y%m%d%H%M%S"), mid, mid)


def flush_partial(cid, buf):
    if buf:
        emit("PARTIAL %d conn=%s" % (len(buf), cid), bytes(buf).decode("utf-8", "replace").replace("\r", "\n") + "\n")


def handle(c, a):
    cid = "%d-%d-%d" % (START, PID, next(_ids)); buf = bytearray(); active[cid] = buf
    emit("CONNECT %s conn=%s" % (a[0], cid))
    try:
        # No idle timeout: the alarm channel is silent between alarms. Dead peers are caught by TCP keepalive.
        c.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        for opt, val in (("TCP_KEEPIDLE", 60), ("TCP_KEEPINTVL", 15), ("TCP_KEEPCNT", 4)):
            if hasattr(socket, opt): c.setsockopt(socket.IPPROTO_TCP, getattr(socket, opt), val)
        while True:
            d = c.recv(65536)
            if not d: break
            buf.extend(d)
            while b"\x1c" in buf:
                i = buf.index(b"\x1c"); m = bytes(buf[:i]); del buf[:i + 1]
                while buf[:1] == b"\r": del buf[:1]
                m = m.lstrip(b"\x0b")
                txt = m.decode("utf-8", "replace")
                emit("MSG %d conn=%s" % (len(m), cid), txt.replace("\r", "\n") + "\n")
                c.sendall(b"\x0b" + make_ack(txt).encode() + b"\x1c\r")
    except Exception as e:
        emit("ERR conn=%s %r" % (cid, e))
    if active.pop(cid, None) is not None: flush_partial(cid, buf)
    emit("CLOSE conn=%s" % cid); c.close()


def on_term(signum, frame):
    try:
        for cid, buf in list(active.items()):
            active.pop(cid, None)
            if buf: emit("PARTIAL %d conn=%s" % (len(buf), cid), bytes(buf).decode("utf-8", "replace").replace("\r", "\n") + "\n", lock_timeout=2)
        emit("STOP signal=%d" % signum, lock_timeout=2)
    except BaseException: pass
    finally: os._exit(0)                                                    # one SIGTERM always exits, whatever happened above


def main():
    signal.signal(signal.SIGTERM, on_term); signal.signal(signal.SIGINT, on_term)
    threading.Thread(target=ntp_loop, daemon=True).start()
    while True:
        try:
            s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind((BIND, PORT)); s.listen(5); break
        except OSError: time.sleep(1)                                      # the interface is not up yet; this is not a clock wait
    emit("LISTEN %s:%d" % (BIND, PORT))
    while True:
        c, a = s.accept(); threading.Thread(target=handle, args=(c, a), daemon=True).start()


if __name__ == "__main__":
    main()
