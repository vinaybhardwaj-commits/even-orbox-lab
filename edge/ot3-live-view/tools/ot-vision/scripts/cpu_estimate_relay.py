#!/usr/bin/env python3
"""CPU estimate of the Pi side of the live view: 2 cameras at 5 fps, ~30 KB MJPEG frames, analysis OFF, one relay client per
camera. Real time, DURATION s. Three parts are measured separately on THIS machine (x86; scale for the Pi):
  1. ffmpeg `-c copy -bsf:v mjpeg2jpeg` per camera (the only per-frame work on the camera path, no decode);
  2. ot-cam's Python side: jpeg_scan + FanOut + JpegServer hand-off, per camera;
  3. the relay server (unix-socket client -> TCP client), both cameras.
Prints percent of ONE core for the total. Needs ffmpeg for part 1 (skipped without)."""
import os, resource, shutil, socket, subprocess, sys, tempfile, threading, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from ot_vision.jpegsock import JpegServer
from ot_vision.ot_cam import jpeg_scan
from ot_vision.relay import RelayPuller, RelayServer

DURATION, FPS, CAMS = float(os.environ.get("DURATION", 20)), 5, 2
TOK = b"cpu-estimate-token-0123456789"


def make_stream(n=100):
    ff = shutil.which("ffmpeg")
    if not ff:
        return None, None
    raw = subprocess.run([ff, "-loglevel", "error", "-f", "lavfi", "-i", f"testsrc2=size=640x360:rate={FPS}", "-frames:v", str(n),
                          "-c:v", "mjpeg", "-q:v", "6", "-f", "mjpeg", "pipe:1"], capture_output=True).stdout
    frames = []
    jpeg_scan(raw, frames.append)
    return ff, frames


def cpu_of(pid_times):
    return pid_times


def part_ffmpeg(ff, frames):
    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    p = subprocess.Popen([ff, "-loglevel", "error", "-f", "mjpeg", "-i", "pipe:0", "-c:v", "copy", "-bsf:v", "mjpeg2jpeg", "-f", "mjpeg", "pipe:1"],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    threading.Thread(target=lambda: [None for _ in iter(lambda: p.stdout.read(65536), b"")], daemon=True).start()
    t0 = time.time()
    for i in range(int(DURATION * FPS)):
        p.stdin.write(frames[i % len(frames)])
        p.stdin.flush()
        time.sleep(max(0, t0 + (i + 1) / FPS - time.time()))
    p.stdin.close()
    p.wait()
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    return (after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime) / DURATION


def part_python(frames):
    """ot-cam python side for ONE camera: scan the pipe bytes, publish latest, JpegServer sends to one local client."""
    d = tempfile.mkdtemp(prefix="cpu", dir="/tmp")
    latest = [(0, None)]
    srv = JpegServer(os.path.join(d, "c.sock"), lambda: latest[0], FPS)
    s = socket.socket(socket.AF_UNIX)
    s.connect(os.path.join(d, "c.sock"))
    threading.Thread(target=lambda: [None for _ in iter(lambda: s.recv(65536), b"")], daemon=True).start()
    t0, c0, buf = time.time(), time.process_time(), b""
    for i in range(int(DURATION * FPS)):
        buf = jpeg_scan(buf + frames[i % len(frames)], lambda j: latest.__setitem__(0, (latest[0][0] + 1, j)))
        time.sleep(max(0, t0 + (i + 1) / FPS - time.time()))
    cpu = (time.process_time() - c0) / DURATION
    srv.close()
    return cpu


def part_relay(frames):
    """Relay server for CAMS cameras with one authenticated client each; the fake ot-cam sockets are in this process too,
    so the fake sockets' cost is counted: an upper bound."""
    d = tempfile.mkdtemp(prefix="cpu", dir="/tmp")
    lat = [[(0, None)] for _ in range(CAMS)]
    fakes = [JpegServer(os.path.join(d, f"r{i}.sock"), (lambda i=i: lat[i][0]), FPS) for i in range(CAMS)]
    srv = RelayServer("127.0.0.1", 0, TOK, {f"r{i}": os.path.join(d, f"r{i}.sock") for i in range(CAMS)}, fps=FPS, allow_loopback=True).start()
    os.makedirs(os.path.join(d, "o"))
    pulls = [RelayPuller("127.0.0.1", srv.port, TOK, f"r{i}", os.path.join(d, "o", f"r{i}.sock"), fps=FPS).start() for i in range(CAMS)]
    t0, c0 = time.time(), time.process_time()
    for i in range(int(DURATION * FPS)):
        for k in range(CAMS):
            lat[k][0] = (lat[k][0][0] + 1, frames[(i + k) % len(frames)])
        time.sleep(max(0, t0 + (i + 1) / FPS - time.time()))
    cpu = (time.process_time() - c0) / DURATION         # server + fakes + the two pullers (ORB3 side) in one process: upper bound
    got = sum(p.frames for p in pulls)
    for p in pulls:
        p.close()
    srv.close()
    return cpu, got


if __name__ == "__main__":
    ff, frames = make_stream()
    if not frames:
        raise SystemExit("needs ffmpeg to build a 640x360 MJPEG test stream")
    kb = sum(map(len, frames)) / len(frames) / 1024
    f = part_ffmpeg(ff, frames)
    p = part_python(frames)
    r, got = part_relay(frames)
    tot = f * CAMS + p * CAMS + r
    print(f"frames ~{kb:.0f} KB, {FPS} fps, {CAMS} cams, {DURATION:.0f} s, this machine")
    print(f"ffmpeg copy+bsf   : {100*f:.2f}% of a core per camera")
    print(f"ot-cam python     : {100*p:.2f}% per camera")
    print(f"relay (+fakes+2 pullers, upper bound): {100*r:.2f}%   (frames pulled: {got})")
    print(f"TOTAL for {CAMS} cams: {100*tot:.1f}% of one core here; at 3x slower core (Pi): {300*tot:.1f}%")
