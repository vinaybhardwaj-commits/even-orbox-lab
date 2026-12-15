import json, os, time, datetime
import vitals_case, case_state, vitals_core as vc
from conftest import DAY, jl

def test_vitals_case_table_and_interleave(parsed, tmp_path):
    out, d = parsed
    case = tmp_path / "case"; case.mkdir()
    (case / "transcript.admin.md").write_text("# T\n\n**13:03:30** [speaker_1] hello one\n  - alt `x`: other\n\n**13:04:05** [speaker_2] second\n\n**15:00:00** [speaker_1] outside\n")
    md, js = vitals_case.build(DAY, "13:03", "13:06", str(case), out_root=out)
    assert "| 13:03 | 97 | 96 | 97 |" in md or "| 13:03 |" in md
    assert "hello one" in md and "second" in md and "outside" not in md and "alt `x`" in md
    assert js["transcript_lines"] == 2 and js["pi_offset_applied_s"] == 0.0 and "orbox3" in js["offset_note"]
    m = {r["minute"]: r for r in js["minutes"]}; assert m["13:03"]["SpO2"] and m["13:03"]["PR"] and m["13:03"]["SpO2_min"] <= m["13:03"]["SpO2"]
    assert md.index("hello one") < md.index("**13:04**") < md.index("second")        # transcript sits under its own minute

def test_vitals_case_alarms_and_extra_columns(parsed):
    out, _ = parsed
    md, js = vitals_case.build(DAY, "13:52", "13:58", None, out_root=out)
    assert "STAT_OFF" in md and "LEAD_OFF" in md and "no transcript lines" in md
    assert any(r["RR"] == 19.5 for r in js["minutes"])             # PLETH resp rate (protocol 1.2) lands in the RR column
    assert any(r["alarm_ends"] == ["STAT_OFF"] for r in js["minutes"])

def test_pi_offset_shifts_pi_rows(parsed):
    out, _ = parsed
    _, a = vitals_case.build(DAY, "13:55", "13:57", None, out_root=out)
    _, b = vitals_case.build(DAY, "13:55", "13:57", None, out_root=out, pi_offset=-120.0)
    assert a["minutes"] != b["minutes"]

# ---------------- case_state (synthetic) ----------------
E0 = datetime.datetime(2026, 11, 10, tzinfo=vc.IST).timestamp()

def mk(tmp_path, patient, head_down_labels, extra_roles=None):
    out = tmp_path / "out" / DAY; out.mkdir(parents=True)
    (out / "patient.jsonl").write_text("".join(json.dumps(p) + "\n" for p in patient))
    fr = tmp_path / "fr"
    for role, rows in {"head-down": head_down_labels, **(extra_roles or {})}.items():
        d = fr / role / DAY; d.mkdir(parents=True)
        (d / "index.jsonl").write_text("".join(json.dumps({"ts": datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "luma": 100, "label": lab}) + "\n" for t, lab in rows))
    return str(tmp_path / "out"), str(fr)

def interval(m0, m1): return {"t_start": E0 + m0 * 60, "t_end": E0 + m1 * 60, "t_start_ist": "", "t_end_ist": ""}
def frames(m0, m1, lab, step=5): return [(E0 + m * 60 + s, lab) for m in range(m0, m1) for s in range(0, 60, step)]

def test_unsupported_when_labels_are_all_ceiling(tmp_path):
    o, f = mk(tmp_path, [interval(780, 786)], frames(700, 900, "ceiling"))
    sj = case_state.run(DAY, o, f)
    assert sj["table_occupied_source"] == "unsupported" and "ceiling" in sj["table_occupied_support"]
    rows = [json.loads(l) for l in open(f"{o}/{DAY}/case_state.jsonl")]
    assert {r["state"] for r in rows} == {"VITALS_ONLY", "IDLE"} and sj["cases"] == []
    assert rows[780]["state"] == "VITALS_ONLY" and rows[780]["table_occupied"] == "unsupported" and rows[780]["frames_label_majority"]["head-down"] == "ceiling"
    assert sj["vitals_intervals"] == [{"start": "13:00", "end": "13:06", "minutes": 6}]
    assert "table_occupied source: **unsupported**" in open(f"{o}/{DAY}/RESULT.md").read()

def test_labels_support_case_logic_and_merge(tmp_path):
    lab = frames(700, 760, "ceiling") + frames(760, 800, "patient") + frames(800, 805, "ceiling") + frames(805, 840, "patient") + frames(840, 900, "ceiling")
    o, f = mk(tmp_path, [interval(770, 790), interval(806, 830), interval(1000, 1010)], lab)
    sj = case_state.run(DAY, o, f)
    assert sj["table_occupied_source"] == "frame labels"
    # CASE 770-790 and 806-830: 15-min gap > 10 => two cases? gap is 790..806 = 16 min -> separate
    assert [(c["start"], c["end"]) for c in sj["cases"]] == [("12:50", "13:10"), ("13:26", "13:50")]
    rows = {r["minute"]: r for r in map(json.loads, open(f"{o}/{DAY}/case_state.jsonl"))}
    assert rows["12:45"]["state"] == "TABLE_ONLY" and rows["12:50"]["state"] == "CASE" and rows["16:45"]["state"] == "VITALS_ONLY" and rows["10:00"]["state"] == "IDLE"
    txt = open(f"{o}/{DAY}/RESULT.md").read(); assert "CASE 12:50-13:10" in txt

def test_gap_under_10_minutes_merges(tmp_path):
    lab = frames(700, 900, "patient")
    o, f = mk(tmp_path, [interval(770, 780), interval(786, 800)], lab)
    sj = case_state.run(DAY, o, f); assert len(sj["cases"]) == 1 and sj["cases"][0]["start"] == "12:50" and sj["cases"][0]["end"] == "13:20"

def test_table_minutes_plugin_overrides_unsupported(tmp_path):
    o, f = mk(tmp_path, [interval(780, 790)], frames(700, 900, "ceiling"))
    tm = tmp_path / "tm.jsonl"; tm.write_text("".join(json.dumps({"minute": "%02d:%02d" % divmod(m, 60), "occupied": 782 <= m < 795}) + "\n" for m in range(1440)))
    sj = case_state.run(DAY, o, f, table_minutes=str(tm))
    assert sj["table_occupied_source"] == "table-minutes file" and sj["cases"][0]["start"] == "13:02" and sj["cases"][0]["end"] == "13:10"

def test_missing_role_is_reported(tmp_path):
    o, f = mk(tmp_path, [], frames(700, 710, "ceiling"))
    sj = case_state.run(DAY, o, f); assert any("side: no index.jsonl" in n for n in sj["frames_notes"]) and sj["frames_rows"]["side"] == 0

def test_none_labels_are_missing_not_a_label(tmp_path):
    o, f = mk(tmp_path, [], frames(700, 710, None), {"head-diag": frames(700, 710, None)})
    sj = case_state.run(DAY, o, f); assert sj["table_occupied_source"] == "unsupported" and "no labelled frames" in sj["table_occupied_support"]
