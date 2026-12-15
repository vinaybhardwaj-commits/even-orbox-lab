import json, os, numpy as np
from conftest import FIX, DAY, jl
import vitals_parse as vp

def test_counts_and_cross_host_dedup(parsed):
    out, d = parsed
    assert d["counts"]["orbox3"]["msg_numerics"] == 6 and d["counts"]["orbox3"]["msg_waveform"] == 1
    assert d["counts"]["pi"]["duplicate"] == 1                       # the orbox3 report re-seen on pi is dropped
    assert d["counts"]["pi"]["truncated"] == 1
    nums = jl(f"{out}/{DAY}/numerics.jsonl")
    assert sum(1 for n in nums if n["name"] == "MDC_PULS_OXIM_SAT_O2" and n["t_recv_ist"].endswith("13:03:21")) == 1

def test_numerics_fields_and_both_protocols(parsed):
    out, _ = parsed; nums = jl(f"{out}/{DAY}/numerics.jsonl")
    n = nums[0]
    for k in ("t_recv", "t_recv_ist", "t_mon", "host", "conn", "code", "name", "value", "unit", "obx_sub_id"): assert k in n
    assert {x["proto"] for x in nums} == {"1.0", "1.2"}
    assert any(x["name"] == "MDC_PULS_OXIM_PLETH_RESP_RATE" and x["proto"] == "1.2" for x in nums)
    spo2 = [x["value"] for x in nums if x["name"] == "MDC_PULS_OXIM_SAT_O2"]; assert all(90 <= v <= 100 for v in spo2)

def test_alarm_rows_and_pairs(parsed):
    out, _ = parsed
    rows = jl(f"{out}/{DAY}/alarms.jsonl"); pairs = jl(f"{out}/{DAY}/alarm_pairs.jsonl")
    assert len(rows) == 5 and {r["phase"] for r in rows} == {"start", "end"}
    st = next(p for p in pairs if p["event_name"] == "MDC_EVT_STAT_OFF")
    assert st["open"] is False and st["closed_reason"] == "end" and 100 < st["duration_s"] < 200 and st["repeats"] == 1       # start 13:52:54 refreshed 13:55:15, end 13:55:18
    lo = next(p for p in pairs if p["event_name"] == "MDC_EVT_LEAD_OFF")
    assert lo["open"] is True and lo["t_end"] is None and lo["open_at_end_of_data"] is True                                   # unpaired start stays open, closed only by end of data

def test_waveforms_npz(parsed):
    out, _ = parsed; w = os.listdir(f"{out}/{DAY}/waveforms")
    assert "ECG_ELEC_POTL_I-13.npz" in w and "PULS_OXIM_PLETH-13.npz" in w and "CONC_AWAY_CO2-13.npz" in w
    z = np.load(f"{out}/{DAY}/waveforms/ECG_ELEC_POTL_I-13.npz")
    assert z["samples"].dtype == np.int16 and z["samp_rate"][0] == 500 and abs(z["resolution"][0] - 0.001221) < 1e-9
    assert z["invalid"].all() and len(z["samples"]) == int(z["block_len"].sum())           # no leads on: every sample 32767
    p = np.load(f"{out}/{DAY}/waveforms/PULS_OXIM_PLETH-13.npz"); assert p["samp_rate"][0] == 60 and p["block_t_recv"].shape == p["block_len"].shape
    c = np.load(f"{out}/{DAY}/waveforms/CONC_AWAY_CO2-13.npz"); assert c["samp_rate"][0] == 40

def test_events_offsets_day_json(parsed):
    out, d = parsed
    ev = jl(f"{out}/{DAY}/events.jsonl"); kinds = {e["kind"] for e in ev}
    assert {"LISTEN", "CONNECT", "ERR", "TRUNCATED_MSG"} <= kinds
    for off in d["monitor_clock_offset_per_boot"].values(): assert -9 < off["median_mon_minus_recv_s"] < -7 and "p95_s" in off
    assert d["unparsed"] == 0 and d["pid_messages"] == 0 and not os.path.exists(f"{out}/{DAY}/pid.admin.jsonl")
    assert "Alarms" in open(f"{out}/{DAY}/RESULT.md").read()

def test_idempotent_rerun(parsed, tmp_path):
    out, d = parsed
    d2 = vp.run(DAY, raw_root=os.path.join(FIX, "raw"), out_root=str(tmp_path)); d3 = vp.run(DAY, raw_root=os.path.join(FIX, "raw"), out_root=str(tmp_path))
    assert d2 == d3 == d
    assert open(f"{tmp_path}/{DAY}/numerics.jsonl").read() == open(f"{out}/{DAY}/numerics.jsonl").read()

def test_pid_goes_only_to_admin_file(tmp_path):
    raw = tmp_path / "raw/pi/2026-11-10"; raw.mkdir(parents=True)
    msg = "MSH|^~\\&|M|M|||20261110130313000+0000||ORU^R01^ORU_R01|5|P|2.6\nPID|||12345^^^Hospital^PI||ZZTEST^PERSON^^^^^L|||||x\nOBR|1||5^M|182777000^monitoring of patient^SCT|||20261110130313+0000\nOBX|1|NM|150456^MDC_PULS_OXIM_SAT_O2^MDC|1.3.1.150456|97|262688^MDC_DIM_PERCENT^MDC|||||R"
    (raw / "raw-13.log").write_text(f"\n### 2026-11-10 13:03:21 1794296001.133 MSG {len(msg)+1}\n{msg}\n")
    import vitals_parse
    d = vitals_parse.run(DAY, raw_root=str(tmp_path / "raw"), out_root=str(tmp_path / "o"))
    assert d["pid_messages"] == 1 and os.path.exists(tmp_path / "o" / DAY / "pid.admin.jsonl")
    for f in os.listdir(tmp_path / "o" / DAY):
        if os.path.isfile(tmp_path / "o" / DAY / f) and ".admin." not in f: assert "ZZTEST" not in open(tmp_path / "o" / DAY / f).read()
