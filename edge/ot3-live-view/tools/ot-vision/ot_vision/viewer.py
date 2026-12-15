"""ot-view: authenticated HTTP viewer bound only to the tailscale address. Never writes frames; Cache-Control: no-store."""
from __future__ import annotations

import base64
import hmac
import ipaddress
import json
import os
import stat
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable, Optional

from .events import latest_events
from .nosignal import NO_SIGNAL_JPEG

ROLES = ("a", "b", "c")
TAILSCALE_V4 = ipaddress.ip_network("100.64.0.0/10")
TAILSCALE_V6 = ipaddress.ip_network("fd7a:115c:a1e0::/48")
STREAM_FPS = 5
MAX_STREAMS = 8              # F4: concurrent MJPEG streams
REQUEST_TIMEOUT = 10.0       # F4: seconds for the request line / headers, and per socket send on a stream
NO_SIGNAL_S = 3.0            # F9/N2: with no frame newer than this the stream sends a NO SIGNAL JPEG part (it never ends)
MIN_TOKEN = 16               # F7


class BindRefused(ValueError):
    pass


def check_bind(host: str, allow_loopback: bool = False) -> str:
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        raise BindRefused(f"bind address must be a literal IP, got {host!r}")
    if ip.version != 4:      # F6: the server is AF_INET only; v6 would fail at bind
        raise BindRefused("only IPv4 tailscale addresses (100.64.0.0/10) are supported")
    if ip.is_unspecified:
        raise BindRefused("refusing to bind to a wildcard address")
    if ip in TAILSCALE_V4:
        return host
    if allow_loopback and ip.is_loopback:
        return host
    raise BindRefused(f"{host} is not a tailscale address")


def load_credentials(path: str, require_root: bool = True) -> tuple:
    """Token file: 'token' (user 'ot') or 'user:token'. Must be root-owned and not group/other accessible."""
    st = os.stat(path)
    if require_root and (st.st_uid != 0 or st.st_mode & 0o077):
        raise PermissionError("credential file must be owned by root with mode 0600/0640-less (no group/other bits)")
    raw = Path(path).read_text().strip()
    if not raw:
        raise ValueError("empty credential file")
    user, _, tok = raw.partition(":") if ":" in raw else ("ot", "", raw)
    check_credentials(user, tok)
    return user, tok


def check_credentials(user: str, tok: str) -> None:
    """F7: no empty user or token, and a token of at least MIN_TOKEN characters."""
    if not user or not tok:
        raise ValueError("credential user and token must not be empty")
    if len(tok) < MIN_TOKEN:
        raise ValueError(f"token must be at least {MIN_TOKEN} characters")


def authorized(header: Optional[str], user: str, token: str) -> bool:
    if not user or not token:
        return False
    if not header or not header.startswith("Basic "):
        return False
    try:
        u, _, p = base64.b64decode(header[6:], validate=True).decode().partition(":")
    except Exception:
        return False
    ok_u = hmac.compare_digest(u.encode(), user.encode())
    ok_p = hmac.compare_digest(p.encode(), token.encode())
    return ok_u and ok_p


LEGACY_PANELS = tuple((r, f"Cam {r.upper()}") for r in ROLES)
ROLE_RE = __import__("re").compile(r"^[a-z0-9-]{1,32}$")
LIVE_PANELS = (("side", "ORB3 side"), ("head-down", "Pi head-down"), ("head-diag", "Pi head-diag"))

# Self-pacing snapshot polling (fix2). Pure functions, unit-tested under node: one request in flight per panel, the next one starts
# when the previous finished, so a slow link lowers fps instead of freezing; errors back off 0.5 s .. 15 s.
PACING_JS = """function nextDelay(fps,tookMs,errs){if(errs>0)return Math.min(15000,500*Math.pow(2,errs-1));return Math.max(0,1000/fps-tookMs)}
function pickFps(q){const v=parseFloat(q);return (v>=1&&v<=10)?v:5}
function ageClass(ageS){return ageS===null||ageS>3?'bad':'ok'}"""

PAGE = """<!doctype html><meta charset=utf-8><title>OT3 cameras</title>
<style>body{background:#111;color:#ddd;font:14px sans-serif;margin:8px}
.g{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.w{min-width:0}.p{position:relative;background:#000;aspect-ratio:16/9;display:flex;align-items:center;justify-content:center}
.p img{width:100%%;height:100%%;object-fit:contain}.c{padding:4px 2px;font-size:13px}.bad{color:#f66}.ok{color:#8c8}
.t{font-weight:bold}.s{color:#aaa}</style>
<div class=g>%s</div>
<script>const R=%s;
function esc(x){return String(x).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
async function t(){let s=null;try{const r=await fetch('status.json',{cache:'no-store'});s=await r.json()}catch(x){}
for(const r of R){const el=document.getElementById('cap-'+r);if(!el)continue;const c=s&&s.cams[r];
if(!c){el.innerHTML='<span class=bad>status unavailable</span>';continue}
let h=c.signal==='ok'?'<span class=ok>live</span> age '+c.age_s.toFixed(1)+' s':'<span class=bad>no signal</span>'+(c.age_s===null?'':' (last frame '+c.age_s.toFixed(0)+' s ago)');
const g=c.guard;h+=' | guard '+(g?esc(g.state)+(g.shift_px===null||g.shift_px===undefined?'':' shift '+g.shift_px+' px')+(g.stale?' <span class=bad>(old)</span>':''):'-');
const e=c.events||{};if(e.light)h+=' | light '+esc(e.light.luma)+(e.light.dark?' <span class=bad>DARK</span>':'');
if(e.motion)h+=' | motion '+(e.motion.moving?'yes':'no');
el.innerHTML=h}}
t();setInterval(t,2000)
%s
const FPS=pickFps(new URLSearchParams(location.search).get('fps'));const last={};
async function pull(r){let errs=0;const im=document.getElementById('i-'+r);
for(;;){const t0=performance.now();
try{const ctl=new AbortController();const to=setTimeout(()=>ctl.abort(),8000);
const resp=await fetch('snap/'+r+'.jpg?'+Date.now(),{cache:'no-store',signal:ctl.signal});
if(!resp.ok){clearTimeout(to);throw new Error('http')}const b=await resp.blob();clearTimeout(to);
const old=im.src;im.src=URL.createObjectURL(b);if(old&&old.startsWith('blob:'))URL.revokeObjectURL(old);last[r]=performance.now();errs=0}
catch(x){errs++}
await new Promise(f=>setTimeout(f,nextDelay(FPS,performance.now()-t0,errs)))}}
setInterval(()=>{for(const r of R){const el=document.getElementById('age-'+r);if(!el)continue;
if(last[r]===undefined){el.textContent='waiting…';el.className='bad';continue}
const a=(performance.now()-last[r])/1000;el.textContent='updated '+a.toFixed(1)+' s ago';el.className=ageClass(a)}},200);
for(const r of R){if(document.getElementById('i-'+r))pull(r)}</script>"""


def make_panels(roles_live, panels=LEGACY_PANELS) -> str:
    out = []
    for r, label in panels:
        if r in roles_live:
            out.append(f'<div class=w><div class=p><img id="i-{r}" alt="{label}"></div>'
                       f'<div class=c><span class=t>{label}</span> <span id="age-{r}" class=bad>waiting…</span> '
                       f'<span class=s id="cap-{r}">…</span></div></div>')
        else:
            out.append(f'<div class=w><div class=p>{label} — awaiting relay</div><div class=c><span class=t>{label}</span></div></div>')
    return "".join(out)


def check_credentials_nonempty(user: str, tok: str) -> None:
    if not user or not tok:
        raise ValueError("credential user and token must not be empty")


class ViewerServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, host: str, port: int, user: str, token: str, sources: dict, root: Path,
                 allow_loopback: bool = False, cams: Optional[dict] = None,
                 request_timeout: float = REQUEST_TIMEOUT, max_streams: int = MAX_STREAMS,
                 panels: Optional[tuple] = None, guard: Optional[Callable[[], dict]] = None):
        check_bind(host, allow_loopback)
        check_credentials_nonempty(user, token)
        self.request_timeout = request_timeout
        self._stream_slots = threading.BoundedSemaphore(max_streams)
        self.max_streams = max_streams
        self.active_streams = 0
        self.user, self.token, self.sources, self.root = user, token, sources, Path(root)
        self.cams = cams or {"a": "a"}      # role -> camera name for events/health
        self.panels = tuple(panels) if panels else LEGACY_PANELS     # ordered (role, label)
        self.guard = guard                  # () -> {role: {"state", "shift_px", "ts"?}} for the ot-guard line under each panel
        for r, _ in self.panels:
            if not ROLE_RE.match(r):
                raise ValueError(f"bad role {r!r}")
        super().__init__((host, port), Handler)


class Handler(BaseHTTPRequestHandler):
    server: ViewerServer
    protocol_version = "HTTP/1.1"

    def setup(self):
        self.timeout = self.server.request_timeout     # F4: idle / stalled sockets time out (reads and sends)
        super().setup()

    def log_message(self, *a):   # no request logging (no URLs/credentials in the journal)
        pass

    def _hdrs(self, code, ctype, length=None, extra=()):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if length is not None:
            self.send_header("Content-Length", str(length))
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()

    def _deny(self):
        body = b"login required\n"
        self._hdrs(401, "text/plain", len(body), [("WWW-Authenticate", 'Basic realm="ot-view"'), ("Connection", "close")])
        self.wfile.write(body)
        self.close_connection = True

    def do_GET(self):
        if not self.authed():
            return self._deny()
        path = self.path.split("?", 1)[0]
        if path in ("/", "/index.html"):
            live = {r for r, _ in self.server.panels if r in self.server.sources}
            body = (PAGE % (make_panels(live, self.server.panels), json.dumps([r for r, _ in self.server.panels]), PACING_JS)).encode()
            self._hdrs(200, "text/html; charset=utf-8", len(body))
            self.wfile.write(body)
        elif path == "/status.json":
            body = json.dumps(self.status()).encode()
            self._hdrs(200, "application/json", len(body))
            self.wfile.write(body)
        elif path.startswith("/snap/") and path.endswith(".jpg"):
            src = self.server.sources.get(path[len("/snap/"):-4])
            if src is None:
                body = b"awaiting relay\n"
                self._hdrs(404, "text/plain", len(body))
                self.wfile.write(body)
                return
            seq, jpeg = src.latest()
            stamp = getattr(src, "stamp", 0.0) or 0.0
            if jpeg is None or (stamp and time.monotonic() - stamp > NO_SIGNAL_S):
                jpeg = NO_SIGNAL_JPEG          # no frame or a stale one: never hand a frozen picture out as live
            self._hdrs(200, "image/jpeg", len(jpeg))
            self.wfile.write(jpeg)
        elif path.startswith("/stream/") and path.endswith(".mjpg"):
            role = path[len("/stream/"):-5]
            src = self.server.sources.get(role)
            if src is None:
                body = b"awaiting relay\n"
                self._hdrs(404, "text/plain", len(body))
                self.wfile.write(body)
                return
            if not self.server._stream_slots.acquire(blocking=False):
                body = b"too many streams\n"
                self._hdrs(503, "text/plain", len(body), [("Connection", "close"), ("Retry-After", "5")])
                self.wfile.write(body)
                self.close_connection = True
                return
            self.server.active_streams += 1
            try:
                self.stream(src)
            finally:
                self.server.active_streams -= 1
                self.server._stream_slots.release()
        else:
            body = b"not found\n"
            self._hdrs(404, "text/plain", len(body))
            self.wfile.write(body)

    def authed(self) -> bool:
        return authorized(self.headers.get("Authorization"), self.server.user, self.server.token)

    def status(self) -> dict:
        cams = {}
        try:
            guard = self.server.guard() if self.server.guard else {}
        except Exception:
            guard = {}
        now_m = time.monotonic()
        for role, cam in self.server.cams.items():
            h = {}
            try:
                h = json.loads((self.server.root / "health" / cam / "health.json").read_text())
            except (OSError, ValueError):
                pass
            src = self.server.sources.get(role)
            stamp = getattr(src, "stamp", 0.0) or 0.0
            age = round(now_m - stamp, 2) if stamp else None
            live = src is not None and getattr(src, "jpeg", None) is not None and age is not None and age <= NO_SIGNAL_S
            cams[role] = {"events": latest_events(self.server.root, cam), "health": h, "age_s": age,
                          "signal": "ok" if live else "no signal", "guard": guard.get(role)}
        return {"cams": cams, "now": time.time()}

    def stream(self, src) -> None:
        b = "otframe"
        self._hdrs(200, f"multipart/x-mixed-replace; boundary={b}", None, [("Connection", "close")])
        self.close_connection = True
        self.wfile.write(f"--{b}\r\n".encode())      # N4: first boundary now; each part then ends with the next one
        last = -1
        dt = 1.0 / STREAM_FPS
        t_frame = time.monotonic()
        t_ns = 0.0
        try:
            while True:
                seq, jpeg = src.latest()
                now = time.monotonic()
                if jpeg is not None and seq != last:
                    last = seq
                    t_frame = now
                    self._part(b, jpeg)
                elif now - t_frame > NO_SIGNAL_S and now - t_ns >= 0.5:
                    t_ns = now          # N2: no frame newer than NO_SIGNAL_S -> in-memory NO SIGNAL image, live frames resume
                    self._part(b, NO_SIGNAL_JPEG)
                time.sleep(dt)
        except (OSError, ValueError):
            return

    def _part(self, b: str, jpeg: bytes) -> None:
        # N4: the trailing boundary lets a browser show the part at once instead of when the next one arrives
        self.wfile.write(f"Content-Type: image/jpeg\r\nContent-Length: {len(jpeg)}\r\n\r\n".encode() + jpeg + f"\r\n--{b}\r\n".encode())
        self.wfile.flush()
