from __future__ import annotations

import argparse
import json
import logging
import signal
import sys

from .recorder import Recorder


def load(path):
    with open(path) as f:
        return json.load(f)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="ot_labcap")
    ap.add_argument("--config", default="/etc/ot-labcap/config.json")
    ap.add_argument("--role", required=True)
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s", stream=sys.stderr)
    cfg = load(a.config)
    r = cfg["roles"].get(a.role)
    if r is None:
        print(f"unknown role {a.role}", file=sys.stderr)
        return 2
    rec = Recorder(a.role, r["port"], cfg.get("root", "/var/lib/ot-labcap"), int(cfg["cap_gb"] * 1e9),
                   cfg.get("max_age_days"))
    signal.signal(signal.SIGTERM, lambda *_: setattr(rec, "stop", True))
    signal.signal(signal.SIGINT, lambda *_: setattr(rec, "stop", True))
    return rec.run()
