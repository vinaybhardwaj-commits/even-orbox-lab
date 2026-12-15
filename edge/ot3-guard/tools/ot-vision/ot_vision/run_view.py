"""ot-view entry point. Refuses to start on a non-tailscale / wildcard address or without a credential file."""
from __future__ import annotations

import argparse
import errno
import os
import sys

from .config import data_root
from .jpegsock import JpegClient
from .viewer import BindRefused, ViewerServer, load_credentials


EXIT_RETRY = 75      # EX_TEMPFAIL: restartable; exit 2 stays for policy refusals only


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bind", required=True, help="tailscale IP of this host")
    ap.add_argument("--port", type=int, default=8480)
    ap.add_argument("--token-file", default="/etc/ot-vision/view.token")
    ap.add_argument("--sock-dir", default="/run/ot-vision")
    ap.add_argument("--roles", default="a", help="roles with a local camera socket")
    a = ap.parse_args(argv)
    try:
        # A systemd LoadCredential= copy is owned by the service user; the root-owned original was vetted by systemd.
        if a.token_file.startswith("cred:"):
            a.token_file = os.path.join(os.environ.get("CREDENTIALS_DIRECTORY", "/nonexistent"), a.token_file[5:])
        cd = os.environ.get("CREDENTIALS_DIRECTORY")
        from_systemd = bool(cd) and os.path.realpath(a.token_file).startswith(os.path.realpath(cd) + os.sep)
        user, tok = load_credentials(a.token_file, require_root=not from_systemd)
        sources = {r: JpegClient(f"{a.sock_dir}/{r}.sock") for r in a.roles.split(",") if r}
        srv = ViewerServer(a.bind, a.port, user, tok, sources, data_root(), cams={r: r for r in sources})
    except OSError as e:
        if e.errno == errno.EADDRNOTAVAIL:     # F5: tailscale address not up yet (boot); systemd restarts on 75
            print(f"ot-view: bind address not available yet: {e}", file=sys.stderr)
            return EXIT_RETRY
        print(f"ot-view: refusing to start: {e}", file=sys.stderr)
        return 2
    except (BindRefused, ValueError) as e:
        print(f"ot-view: refusing to start: {e}", file=sys.stderr)
        return 2
    srv.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
