"""Relay entry points.  serve (Pi):  python -m ot_vision.run_relay serve --bind <pi tailscale ip> --roles head-down,head-diag
                       pull  (ORB3): python -m ot_vision.run_relay pull --host <pi tailscale ip> --role head-down
Both refuse a non-tailscale address (serve) or a missing/weak token file (exit 2). Exit 75 = address not up yet (restartable)."""
from __future__ import annotations

import argparse
import errno
import os
import signal
import sys
import threading

from .relay import RELAY_PORT, RelayPuller, RelayServer, load_token
from .viewer import BindRefused, check_bind

EXIT_RETRY = 75


def token_path(p: str) -> tuple:
    """-> (path, require_root). 'cred:name' = systemd LoadCredential copy (root-vetted by systemd)."""
    cd = os.environ.get("CREDENTIALS_DIRECTORY")
    if p.startswith("cred:"):
        return os.path.join(cd or "/nonexistent", p[5:]), False
    return p, True


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sv = sub.add_parser("serve")
    sv.add_argument("--bind", required=True, help="the Pi's tailscale IP")
    sv.add_argument("--port", type=int, default=RELAY_PORT)
    sv.add_argument("--roles", required=True)
    sv.add_argument("--sock-dir", default="/run/ot-vision")
    sv.add_argument("--token-file", default="/etc/ot-vision/relay.token")
    sv.add_argument("--health-file", default="/run/ot-vision/guard-health.json")
    sv.add_argument("--fps", type=float, default=5.0)
    pl = sub.add_parser("pull")
    pl.add_argument("--host", required=True, help="the Pi's tailscale IP")
    pl.add_argument("--port", type=int, default=RELAY_PORT)
    pl.add_argument("--role", required=True)
    pl.add_argument("--sock-dir", default="/run/ot-vision")
    pl.add_argument("--token-file", default="/etc/ot-vision/relay.token")
    pl.add_argument("--fps", type=float, default=5.0)
    a = ap.parse_args(argv)
    done = threading.Event()
    try:
        path, req_root = token_path(a.token_file)
        token = load_token(path, require_root=req_root)
        if a.cmd == "serve":
            check_bind(a.bind)
            roles = {r: f"{a.sock_dir}/{r}.sock" for r in a.roles.split(",") if r}
            node = RelayServer(a.bind, a.port, token, roles, a.health_file, a.fps).start()
        else:
            check_bind(a.host)
            node = RelayPuller(a.host, a.port, token, a.role, f"{a.sock_dir}/{a.role}.sock", a.fps).start()
    except OSError as e:
        if e.errno == errno.EADDRNOTAVAIL:
            print(f"ot-relay: address not available yet: {e}", file=sys.stderr)
            return EXIT_RETRY
        print(f"ot-relay: refusing to start: {type(e).__name__}", file=sys.stderr)
        return 2
    except (BindRefused, ValueError) as e:
        print(f"ot-relay: refusing to start: {e}", file=sys.stderr)
        return 2
    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, lambda *_: done.set())
    done.wait()
    node.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
