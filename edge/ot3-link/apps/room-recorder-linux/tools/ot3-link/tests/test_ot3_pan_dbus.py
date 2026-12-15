"""ot3_pan_dbus with a fake dbus module (no bus, no Bluetooth)."""
import pathlib
import sys
import types

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "common"))
import ot3_pan_dbus as m  # noqa: E402


class FakeObj:
    def __init__(self, bus, path):
        self.bus, self.path = bus, path


class FakeIface:
    def __init__(self, obj, name):
        self.obj, self.name, self.bus = obj, name, obj.bus

    def Connect(self, prof):
        self.bus.calls.append(("Connect", self.obj.path, self.name, prof))
        if self.bus.fail_connect:
            raise RuntimeError("org.bluez.Error.Failed")
        if self.bus.stop_in_connect:
            raise m._Stop()
        return "bnep0"

    def Disconnect(self):
        self.bus.calls.append(("Disconnect", self.obj.path))

    def Register(self, uuid, br):
        self.bus.calls.append(("Register", self.obj.path, self.name, uuid, br))

    def Unregister(self, uuid):
        self.bus.calls.append(("Unregister", uuid))

    def Get(self, iface, prop):
        self.bus.polls += 1
        if self.bus.polls > self.bus.alive_polls:
            if self.bus.stop_with_signal:
                raise m._Stop()
            return False if prop == "Connected" else (_ for _ in ()).throw(RuntimeError("gone"))
        return True


class FakeBus:
    def __init__(self, alive_polls=2, fail_connect=False, stop_with_signal=False, stop_in_connect=False):
        self.stop_in_connect = stop_in_connect
        self.calls, self.polls = [], 0
        self.alive_polls, self.fail_connect, self.stop_with_signal = alive_polls, fail_connect, stop_with_signal

    def get_object(self, svc, path):
        assert svc == "org.bluez"
        return FakeObj(self, path)


def patch(monkeypatch, bus):
    fake = types.SimpleNamespace(Interface=FakeIface)
    monkeypatch.setattr(m, "_bus", lambda: (fake, bus))


def test_connect_path_and_exit_nonzero_on_disconnect(monkeypatch, tmp_path):
    bus = FakeBus(alive_polls=2)
    patch(monkeypatch, bus)
    f = tmp_path / "if"
    rc = m.connect("aa:bb:cc:dd:ee:ff", str(f), sleep=lambda _s: None)
    assert rc == 1
    assert bus.calls[0] == ("Connect", "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF", "org.bluez.Network1", "nap")
    assert f.read_text().strip() == "bnep0"
    assert bus.polls == 3  # two Connected, then lost


def test_connect_failure_exit_1(monkeypatch):
    patch(monkeypatch, FakeBus(fail_connect=True))
    assert m.connect("AA:BB:CC:DD:EE:FF", sleep=lambda _s: None) == 1


def test_connect_term_disconnects_and_exits_0(monkeypatch):
    bus = FakeBus(alive_polls=1, stop_with_signal=True)
    patch(monkeypatch, bus)
    assert m.connect("AA:BB:CC:DD:EE:FF", sleep=lambda _s: None) == 0
    assert ("Disconnect", "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF") in bus.calls


def test_serve_registers_nap_on_bridge_and_fails_when_bluetoothd_gone(monkeypatch):
    bus = FakeBus(alive_polls=1)
    patch(monkeypatch, bus)
    assert m.serve("pan0", sleep=lambda _s: None) == 1
    assert bus.calls[0] == ("Register", "/org/bluez/hci0", "org.bluez.NetworkServer1", "nap", "pan0")


def test_serve_term_unregisters(monkeypatch):
    bus = FakeBus(alive_polls=0, stop_with_signal=True)
    patch(monkeypatch, bus)
    assert m.serve("pan0", sleep=lambda _s: None) == 0
    assert ("Unregister", "nap") in bus.calls


def test_bad_mac_rejected():
    assert m.main(["connect", "nope"]) == 2


def test_term_during_blocking_connect_exits_0(monkeypatch):
    patch(monkeypatch, FakeBus(stop_in_connect=True))
    assert m.connect("AA:BB:CC:DD:EE:FF", sleep=lambda _s: None) == 0
