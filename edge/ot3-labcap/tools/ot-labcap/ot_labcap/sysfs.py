"""USB port -> ALSA card, from sysfs only (no mixer access, no arecord -l parsing)."""
from __future__ import annotations

import glob
import os
import re

SYSROOT = "/sys/bus/usb/devices"


def resolve_card(port, sysroot=SYSROOT):
    """Return {"id": ALSA card id or None, "num": int} for USB `port` (e.g. "3-4", "1-1.2"), or None when absent.

    Looks at <sysroot>/<port>:*/sound/card*. The ':' makes the match exact (1-1.1 never matches 1-1.1.2)."""
    if not re.fullmatch(r"[0-9]+(-[0-9]+)(\.[0-9]+)*", port or ""):
        return None
    for d in sorted(glob.glob(os.path.join(sysroot, port + ":*", "sound", "card*"))):
        m = re.fullmatch(r"card([0-9]+)", os.path.basename(d))
        if not m:
            continue
        cid = None
        try:
            with open(os.path.join(d, "id")) as f:
                cid = f.read().strip() or None
        except OSError:
            pass
        return {"id": cid, "num": int(m.group(1))}
    return None


def alsa_device(card):
    """plughw device string so the hardware rate/format may differ from 16 kHz mono S16."""
    return f"plughw:CARD={card['id']}" if card.get("id") else f"plughw:{card['num']}"
