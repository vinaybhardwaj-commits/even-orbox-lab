import glob, os, signal, socket, subprocess, sys, time, importlib
import pytest
from conftest import HERE
LISTENER = os.path.join(os.path.dirname(HERE), "listener", "hl7_listen.py")
MSG = "MSH|^~\\&|MINDRAY_|MINDRAY|||20261110130313000+0000||ORU^R01^ORU_R01|%s|P|2.6\rPID|||^^^Hospital^PI\rOBX|1|NM|150456^MDC_PULS_OXIM_SAT_O2^MDC|1.3.1.150456|97|262688^MDC_DIM_PERCENT^MDC|||||R\r"

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p

def start(tmp_path, **env):
    port = free_port()
    e = {**os.environ, "HL7_BIND": "127.0.0.1", "HL7_PORT": str(port), "STATE_DIRECTORY": str(tmp_path), "HL7_NTP_CMD": "echo NTPSynchronized=yes", **env}
    p = subprocess.Popen([sys.executable, LISTENER], env=e, stderr=subprocess.PIPE)
    return p, port

def connect(port):
    for _ in range(100):
        try: return socket.create_connection(("127.0.0.1", port), timeout=2)
        except OSError: time.sleep(0.1)
    raise AssertionError("listener did not come up")

def records(tmp_path):
    import vitals_core as vc
    out = []
    for f in sorted(glob.glob(str(tmp_path / "*" / "raw-*.log"))): out += vc.read_records(f, "t")
    return out

def stop(p, sig=signal.SIGTERM):
    p.send_signal(sig); p.wait(10)

def test_listener_acks_and_logs_with_unique_conn_ids(tmp_path):
    import vitals_core as vc
    p, port = start(tmp_path)
    try:
        s = connect(port); s.sendall(b"\x0b" + (MSG % 77).encode() + b"\x1c\r"); s.settimeout(3); ack = s.recv(4096)
        assert ack.startswith(b"\x0b") and b"MSA|AA|77" in ack and ack.endswith(b"\x1c\r")      # protocol ACK only
        s.close(); time.sleep(0.4)
    finally: stop(p)
    r = records(tmp_path)
    assert [x["kind"] for x in r] == ["LISTEN", "CONNECT", "MSG", "CLOSE", "STOP"] and not r[2]["truncated"]
    assert r[1]["conn_no"] == r[2]["conn_no"] and "-" in r[1]["conn_no"] and int(r[1]["conn_no"].split("-")[0]) > 1_700_000_000 and r[1]["conn_no"].count("-") == 2       # <start-epoch>-<pid>-<n>
    assert vc.parse_message(r[2]["text"])["ctrl_id"] == "77"

def test_f11_connection_ids_are_unique_across_restarts(tmp_path):
    ids = []
    for _ in range(2):
        p, port = start(tmp_path)
        try: s = connect(port); s.sendall(b"\x0b" + (MSG % 1).encode() + b"\x1c\r"); s.recv(4096); s.close(); time.sleep(0.3)
        finally: stop(p)
        time.sleep(1.1)
    ids = [x["conn_no"] for x in records(tmp_path) if x["kind"] == "CONNECT"]
    assert len(ids) == 2 and len(set(ids)) == 2 and ids[0].endswith("-1") and ids[1].endswith("-1")        # same counter value, different start epoch

def test_f11_partial_frame_at_disconnect_is_logged(tmp_path):
    import vitals_core as vc
    p, port = start(tmp_path)
    try:
        s = connect(port); half = (MSG % 42)[:60]; s.sendall(b"\x0b" + half.encode()); time.sleep(0.2); s.close(); time.sleep(0.5)
    finally: stop(p)
    r = records(tmp_path); part = [x for x in r if x["kind"] == "PARTIAL"]
    assert len(part) == 1 and part[0]["nbytes"] == len(half) + 1 and part[0]["text"].startswith("\x0bMSH") or part[0]["text"].startswith("MSH")
    assert "ORU^R01" in part[0]["text"] and not any(x["kind"] == "MSG" for x in r)                    # a partial frame is never mistaken for a message

def test_f11_sigterm_flushes_partial_frames_of_open_connections(tmp_path):
    p, port = start(tmp_path)
    try:
        s = connect(port); s.sendall(b"\x0b" + (MSG % 42)[:50].encode()); time.sleep(0.4)
        stop(p)
    finally:
        if p.poll() is None: p.kill()
    r = records(tmp_path); kinds = [x["kind"] for x in r]
    assert "PARTIAL" in kinds and kinds[-1] == "STOP" and kinds.index("PARTIAL") < kinds.index("STOP")
    s.close()

def test_f11_file_and_stamp_come_from_the_same_timestamp(tmp_path, monkeypatch):
    monkeypatch.setenv("STATE_DIRECTORY", str(tmp_path)); monkeypatch.setenv("HL7_NTP_CMD", "echo NTPSynchronized=yes")
    sys.path.insert(0, os.path.dirname(LISTENER)); sys.modules.pop("hl7_listen", None)
    hl = importlib.import_module("hl7_listen")
    hl._ntp["ok"] = True
    t = 1794249000.0 + 86400 - 0.1              # 2026-11-10 23:59:59.9 IST
    hl.emit("MSG 5 conn=1-1", "x\n", t=t); hl.emit("MSG 5 conn=1-1", "y\n", t=t + 0.2)
    a = open(tmp_path / "2026-11-10" / "raw-23.log").read(); b = open(tmp_path / "2026-11-11" / "raw-00.log").read()
    assert "23:59:59 " in a and "00:00:00 " in b and "x" in a and "y" in b and "y" not in a

def load_listener(monkeypatch, tmp_path):
    monkeypatch.setenv("STATE_DIRECTORY", str(tmp_path)); monkeypatch.setenv("HL7_NTP_CMD", "echo NTPSynchronized=yes")
    sys.path.insert(0, os.path.dirname(LISTENER)); sys.modules.pop("hl7_listen", None)
    return importlib.import_module("hl7_listen")

def exchange(port, ctrl):
    s = connect(port); s.settimeout(3); t0 = time.time(); s.sendall(b"\x0b" + (MSG % ctrl).encode() + b"\x1c\r"); ack = s.recv(4096); return s, ack, time.time() - t0

# ---- fix2 N2: bind and accept at once; never wait for the clock; tag instead
def test_n2_unsynced_clock_does_not_delay_accept_and_tags_every_record(tmp_path):
    t0 = time.time()
    p, port = start(tmp_path, HL7_NTP_CMD="echo NTPSynchronized=no")
    try:
        s, ack, _ = exchange(port, 3); up = time.time() - t0; s.close(); time.sleep(0.3)
    finally: stop(p)
    assert up < 2.5 and b"MSA|AA|3" in ack                                          # the old listener refused connects for HL7_CLOCK_WAIT_S (120 s)
    r = records(tmp_path); assert [x["kind"] for x in r][:4] == ["LISTEN", "CONNECT", "MSG", "CLOSE"]
    assert all(x["clock_unsynced"] for x in r)                                       # every record, including LISTEN and STOP

def test_n2_a_bad_year_is_tagged(monkeypatch, tmp_path):
    hl = load_listener(monkeypatch, tmp_path); hl._ntp["ok"] = True
    assert hl.clock_tag(1_577_836_800.0) == " clock_unsynced clock_badyear"          # 2020 even though NTP claims synced
    assert hl.clock_tag(1794249000.0) == ""
    hl._ntp["ok"] = False; assert hl.clock_tag(1794249000.0) == " clock_unsynced"
    hl.emit("MSG 1 conn=1-1-1", "x\n", t=1_577_836_800.0)
    assert "clock_unsynced clock_badyear" in open(tmp_path / "2020-01-01" / "raw-05.log").read()

def test_n2_listener_restart_is_not_a_monitor_boot():
    import vitals_parse as vp
    data = [float(t) for t in range(0, 100, 10)] + [float(t) for t in range(400, 500, 10)]        # 300 s gap
    st, cl = vp.find_boots(data, [(395.0, "pi")], listen_times=[(392.0, "pi")])                    # the listener restarted in the gap, the monitor reconnected
    assert len(st) == 1 and cl == [(90.0, 400.0, False)]
    st, cl = vp.find_boots(data, [(395.0, "pi")], listen_times=[])                                 # no restart: a CONNECT in the gap is a monitor boot
    assert len(st) == 2 and cl[0][2] is True
    st, cl = vp.find_boots(data, [(395.0, "pi"), (395.5, "orbox3")], listen_times=[(392.0, "pi")]) # the other host's listener stayed up and saw a fresh CONNECT
    assert len(st) == 2

def test_n2_parse_does_not_split_a_boot_at_a_listener_restart(tmp_path):
    from conftest import DAY, EPOCH0, msg_ev, numerics_msg, write_raw
    import vitals_parse as vp
    raw = str(tmp_path / "raw"); t = EPOCH0 + 13 * 3600
    ev = [(t, "CONNECT", "192.168.50.2 conn=1-1-1", "")] + [msg_ev(t + 10 * i, numerics_msg(i, t + 10 * i, 97, 80), "1-1-1") for i in range(1, 8)]
    t2 = t + 400
    ev += [(t2, "LISTEN", "192.168.50.1:2575", ""), (t2 + 1, "CONNECT", "192.168.50.2 conn=2-1-1", "")] + [msg_ev(t2 + 10 * i, numerics_msg(i, t2 + 10 * i, 97, 80), "2-1-1") for i in range(1, 8)]
    write_raw(raw, "pi", DAY, ev)
    d = vp.run(DAY, raw_root=raw, out_root=str(tmp_path / "o"), hosts=("pi",))
    assert len(d["boots"]) == 1

# ---- fix2 N3: no subprocess on the write path; a hung timedatectl never delays ACK or STOP; one SIGTERM exits
def test_n3_hung_ntp_command_never_delays_acks(tmp_path):
    p, port = start(tmp_path, HL7_NTP_CMD="sleep 60")
    try:
        worst = 0; s = None
        for i in range(13):                                                          # the old code stalled 5 s whenever its 10 s NTP cache expired
            s2, ack, dt = exchange(port, i); worst = max(worst, dt); s = s2; time.sleep(0.9)
        s.close()
    finally: stop(p)
    assert worst < 1.0

def test_n3_emit_runs_no_subprocess(monkeypatch, tmp_path):
    hl = load_listener(monkeypatch, tmp_path)
    def boom(*a, **k): raise AssertionError("subprocess on the write path")
    monkeypatch.setattr(hl.subprocess, "Popen", boom); monkeypatch.setattr(hl.subprocess, "run", boom)
    hl.emit("MSG 1 conn=1-1-1", "x\n"); assert (tmp_path / time.strftime("%Y-%m-%d")).exists()

def test_n3_sigterm_with_hung_ntp_stops_with_one_signal(tmp_path):
    p, port = start(tmp_path, HL7_NTP_CMD="sleep 60")
    try:
        s = connect(port); s.sendall(b"\x0b" + (MSG % 1)[:40].encode()); time.sleep(0.5)
        t0 = time.time(); p.send_signal(signal.SIGTERM); p.wait(5); took = time.time() - t0
    finally:
        if p.poll() is None: p.kill()
    kinds = [x["kind"] for x in records(tmp_path)]
    assert took < 3 and kinds[-1] == "STOP" and "PARTIAL" in kinds

def test_n3_sigterm_exits_even_if_the_log_dir_is_unwritable(tmp_path):
    p, port = start(tmp_path)
    try:
        connect(port); os.chmod(tmp_path, 0o500)
        if os.access(tmp_path, os.W_OK): pytest.skip("running as root")
        p.send_signal(signal.SIGTERM); p.wait(5)
    finally:
        os.chmod(tmp_path, 0o700)
        if p.poll() is None: p.kill()
    assert p.returncode == 0

# ---- fix2 N4: the conn id carries the pid
def test_n4_two_processes_started_in_the_same_second_get_different_conn_ids(tmp_path):
    a, pa = start(tmp_path / "a"); b, pb = start(tmp_path / "b")
    try:
        for port in (pa, pb): s, _, _ = exchange(port, 1); s.close()
        time.sleep(0.3)
    finally: stop(a); stop(b)
    ia = [x["conn_no"] for x in records(tmp_path / "a") if x["kind"] == "CONNECT"][0]; ib = [x["conn_no"] for x in records(tmp_path / "b") if x["kind"] == "CONNECT"][0]
    assert ia != ib and ia.split("-")[1] == str(a.pid) and ib.split("-")[1] == str(b.pid) and ia.endswith("-1") and ib.endswith("-1")

def test_f10_unit_orders_after_time_sync():
    u = open(os.path.join(os.path.dirname(HERE), "listener", "ot-vitals-hl7.service")).read()
    assert "After=network-online.target time-sync.target" in u and "Wants=time-sync.target" in u
