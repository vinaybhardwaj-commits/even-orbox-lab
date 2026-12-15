import glob, json, os, re, sys
from conftest import DAY, EPOCH0, FIX, HERE, alarm_msg, msg_ev, numerics_msg, write_raw, jl
import vitals_core as vc, vitals_parse as vp

# ---- F12: nothing identifying in the committed fixtures (the repo is public)
def test_f12_no_pid_name_or_id_in_any_fixture():
    files = glob.glob(os.path.join(FIX, "**", "*.log"), recursive=True) + glob.glob(os.path.join(FIX, "**", "*.jsonl"), recursive=True)
    assert files
    bad = []
    for fn in files:
        for line in open(fn, encoding="utf-8", errors="replace"):
            f = line.rstrip("\n").split("|")
            if f[0] == "PID":                                       # every field after PID-1 must be empty
                for i, v in enumerate(f[2:], 2):
                    if v.strip(): bad.append((os.path.basename(fn), "PID-%d" % i))
            if f[0] == "PV1" and any(x.strip() for x in f[3:]): bad.append((os.path.basename(fn), "PV1"))
    assert not bad, bad

def test_f12_fixture_builder_blanks_pid_and_pv1_and_fixes_the_byte_count():
    sys.path.insert(0, HERE)
    src = open(os.path.join(HERE, "make_fixtures.py")).read()
    ns = {"__name__": "x", "re": re, "os": os}
    exec(src[src.index("def sanitize"):src.index("def w(host")], ns)
    body = "MSH|^~\\&|M|M|||2026||ORU^R01^X|1|P|2.6\nPID|1||12345^^^Hospital^PI~98765^^^Other^MR||ZZNAME^GIVEN^^^^^L|||19700101|F|x||12 ADDR RD^^CITY^ST^560001|||98765432100|||unknownrace\nPV1||I|ROOM1^^^|||DR^X|||||||||||V99\nOBX|1|NM|1^A^MDC|1|2"
    rec = "### 2026-11-10 13:00:00 1.000 MSG %d\n%s\n" % (len(body.encode()) + 1, body)
    out = ns["sanitize"](rec)
    assert "ZZNAME" not in out and "12345" not in out and "19700101" not in out and "ROOM1" not in out and "V99" not in out and "DR^X" not in out
    assert "98765" not in out and "ADDR" not in out and "560001" not in out and "CITY" not in out and "unknownrace" not in out          # PID-3 repeat, PID-11, PID-13
    assert "\nPID|1" in out and all(not x for x in [l for l in out.split("\n") if l.startswith("PID")][0].split("|")[2:])
    new_body = out.split("\n", 1)[1].rstrip("\n"); assert int(out.split()[5]) == len(new_body.encode()) + 1          # header count fixed
    assert "PV1||I|" in out and "OBX|1|NM|1^A^MDC|1|2" in out             # structure and the measurement survive

def test_f12_a_pid_with_a_name_is_detected_as_demographics():
    m = vc.parse_message("MSH|^~\\&|M|M|||2026||ORU^R01^X|1|P|2.6\nPID|||^^^Hospital^PI||ZZ^PERSON^^^^^L|||||")
    assert m["pid_present"] is True
    assert vc.parse_message("MSH|^~\\&|M|M|||2026||ORU^R01^X|1|P|2.6\nPID|||^^^Hospital^PI||^^^^^^L|||||unknownrace")["pid_present"] is False

# ---- F6: offsets per monitor boot, no pi-vs-orbox3 claim
def two_boot_raw(tmp_path):
    raw = str(tmp_path / "raw"); t = EPOCH0 + 13 * 3600
    ev1 = [(t, "CONNECT", "192.168.50.2", "")] + [msg_ev(t + 10 * i, numerics_msg(i + 1, t + 10 * i, 97, 80, mon_off=-8.0)) for i in range(1, 11)]
    t2 = t + 400                                                                          # 300 s gap + CONNECT: the monitor was off
    ev2 = [(t2, "CONNECT", "192.168.50.2", "")] + [msg_ev(t2 + 10 * i, numerics_msg(i + 1, t2 + 10 * i, 97, 80, mon_off=-10.0)) for i in range(1, 11)]
    write_raw(raw, "pi", DAY, ev1 + ev2); return raw

def test_f6_offsets_are_reported_per_monitor_boot(tmp_path):
    d = vp.run(DAY, raw_root=two_boot_raw(tmp_path), out_root=str(tmp_path / "o"), hosts=("pi",))
    ob = d["monitor_clock_offset_per_boot"]
    assert len(d["boots"]) == 2 and abs(ob[0]["median_mon_minus_recv_s"] + 8.0) < 0.01 and abs(ob[1]["median_mon_minus_recv_s"] + 10.0) < 0.01
    assert "host_median_mon_minus_recv_s" not in d and "monitor_clock_offset_per_connection" not in d

def test_f6_no_pi_vs_orbox3_claim_anywhere(tmp_path, parsed):
    import vitals_case
    out, d = parsed
    md, js = vitals_case.build(DAY, "13:52", "13:58", None, out_root=out)
    for text in (md, js["offset_note"], open(f"{out}/{DAY}/RESULT.md").read(), open(os.path.join(HERE, "..", "README.md")).read()):
        assert "+0.08" not in text and "0.079" not in text and "run +" not in text
    assert "per monitor boot" in md

def test_f6_freshness_uses_the_per_boot_offset(tmp_path):
    # boot 1 reports are stamped 10 s early; with a single global offset (-8) they would still be inside 30 s, so use a big step to prove per-boot correction
    raw = str(tmp_path / "raw"); t = EPOCH0 + 13 * 3600
    ev = [(t, "CONNECT", "192.168.50.2", "")] + [msg_ev(t + 10 * i, numerics_msg(i + 1, t + 10 * i, 97, 80, mon_off=-60.0)) for i in range(1, 12)]     # monitor stamps 60 s early
    write_raw(raw, "pi", DAY, ev)
    d = vp.run(DAY, raw_root=raw, out_root=str(tmp_path / "o"), hosts=("pi",))
    assert abs(d["monitor_clock_offset_per_boot"][0]["median_mon_minus_recv_s"] + 60) < 0.01 and d["patient_intervals"] == 1     # corrected by -60 -> fresh, not rejected as stale

# ---- F11/F10 parse side
def test_parse_counts_partial_and_clock_unsynced_and_ignores_partial_as_message(tmp_path):
    raw = str(tmp_path / "raw"); t = EPOCH0 + 13 * 3600
    ev = [(t, "LISTEN", "192.168.50.1:2575", ""), (t + 1, "CONNECT", "192.168.50.2 conn=5-1 clock_unsynced", ""), msg_ev(t + 5, numerics_msg(1, t + 5, 97, 80), "5-1"),
          (t + 9, "PARTIAL", "20 conn=5-1", "\x0bMSH|^~\\&|MINDRAY_|MIN"), (t + 10, "CLOSE", "conn=5-1", "")]
    write_raw(raw, "pi", DAY, ev)
    d = vp.run(DAY, raw_root=raw, out_root=str(tmp_path / "o"), hosts=("pi",)); c = d["counts"]["pi"]
    assert c["partial"] == 1 and c["clock_unsynced"] == 1 and c["msg_numerics"] == 1 and c.get("unparsed_msg", 0) == 0
    assert any(e["kind"] == "PARTIAL" for e in jl(f"{tmp_path}/o/{DAY}/events.jsonl"))
    assert jl(f"{tmp_path}/o/{DAY}/numerics.jsonl")[0]["conn"] == "pi:c5-1"
