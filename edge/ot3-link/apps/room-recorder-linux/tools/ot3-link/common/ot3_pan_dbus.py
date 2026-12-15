#!/usr/bin/env python3
"""ot3_pan_dbus: bluetoothd PAN over D-Bus (replaces bluez-tools bt-network, which
segfaults on the Pi). Foreground processes, so systemd supervision is unchanged.

  ot3_pan_dbus.py connect MAC [--iface-file F] [--hci hci0] [--poll S]
      PANU: org.bluez.Network1.Connect("nap") on /org/bluez/<hci>/dev_XX, writes
      the interface name (bnep0) to F, stays while Connected, exits 1 on loss.
  ot3_pan_dbus.py serve BRIDGE [--hci hci0] [--poll S]
      NAP: org.bluez.NetworkServer1.Register("nap", BRIDGE), stays while
      bluetoothd is reachable, Unregister on SIGTERM/SIGINT.
No routing, NAT or sysctl. python3-dbus (Ubuntu main) is imported lazily.
"""
import argparse
import re
import signal
import sys
import time

BLUEZ = "org.bluez"
MAC_RE = re.compile(r"^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$")


def dev_path(hci, mac):
    return "/org/bluez/%s/dev_%s" % (hci, mac.upper().replace(":", "_"))


def _bus():
    import dbus  # noqa: PLC0415  (lazy so tests can inject a fake module)
    return dbus, dbus.SystemBus()


class _Stop(BaseException):
    pass


def _install_signals():
    def h(_s, _f):
        raise _Stop()
    signal.signal(signal.SIGTERM, h)
    signal.signal(signal.SIGINT, h)


def connect(mac, iface_file=None, hci="hci0", poll=2.0, sleep=time.sleep):
    dbus, bus = _bus()
    path = dev_path(hci, mac)
    obj = bus.get_object(BLUEZ, path)
    net = dbus.Interface(obj, "org.bluez.Network1")
    props = dbus.Interface(obj, "org.freedesktop.DBus.Properties")
    try:
        iface = str(net.Connect("nap"))
    except _Stop:  # SIGTERM during the blocking call: clean exit
        return 0
    except Exception as e:  # dbus.DBusException and friends
        print("ot3-pan-dbus: Network1.Connect failed: %s" % e, file=sys.stderr)
        return 1
    print("ot3-pan-dbus: connected iface=%s" % iface, flush=True)
    if iface_file:
        with open(iface_file, "w") as f:
            f.write(iface + "\n")
    try:
        while True:
            sleep(poll)
            try:
                if not bool(props.Get("org.bluez.Network1", "Connected")):
                    print("ot3-pan-dbus: Network1 no longer Connected", file=sys.stderr)
                    return 1
            except Exception as e:
                print("ot3-pan-dbus: lost bluetoothd/device: %s" % e, file=sys.stderr)
                return 1
    except _Stop:
        try:
            net.Disconnect()
        except Exception:
            pass
        return 0


def serve(bridge, hci="hci0", poll=5.0, sleep=time.sleep):
    dbus, bus = _bus()
    adapter = bus.get_object(BLUEZ, "/org/bluez/%s" % hci)
    srv = dbus.Interface(adapter, "org.bluez.NetworkServer1")
    props = dbus.Interface(adapter, "org.freedesktop.DBus.Properties")
    try:
        srv.Register("nap", bridge)
    except Exception as e:
        print("ot3-pan-dbus: NetworkServer1.Register failed: %s" % e, file=sys.stderr)
        return 1
    print("ot3-pan-dbus: NAP registered on %s" % bridge, flush=True)
    try:
        while True:
            sleep(poll)
            try:
                props.Get("org.bluez.Adapter1", "Powered")
            except Exception as e:
                print("ot3-pan-dbus: bluetoothd gone: %s" % e, file=sys.stderr)
                return 1
    except _Stop:
        try:
            srv.Unregister("nap")
        except Exception:
            pass
        return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("connect")
    c.add_argument("mac")
    c.add_argument("--iface-file")
    c.add_argument("--hci", default="hci0")
    c.add_argument("--poll", type=float, default=2.0)
    s = sub.add_parser("serve")
    s.add_argument("bridge")
    s.add_argument("--hci", default="hci0")
    s.add_argument("--poll", type=float, default=5.0)
    a = ap.parse_args(argv)
    if a.cmd == "connect" and not MAC_RE.match(a.mac):
        print("bad MAC", file=sys.stderr)
        return 2
    _install_signals()
    if a.cmd == "connect":
        return connect(a.mac, a.iface_file, a.hci, a.poll)
    return serve(a.bridge, a.hci, a.poll)


if __name__ == "__main__":
    sys.exit(main())
