#!/usr/bin/env python3
"""case_state.py --day D : when does a case actually start? Joins monitor patient intervals (patient.jsonl from vitals_parse.py) with the camera
archive on t4 (~/eta-data/ot3-frames/<role>/<day>/index.jsonl; roles head-diag, head-down, side; rows {ts (UTC), luma, label}).
Writes <day>/case_state.jsonl (one row per IST minute), case_state.json (support report + intervals) and a section in <day>/RESULT.md.

state per minute: CASE = vitals_connected AND table_occupied; VITALS_ONLY = vitals only; TABLE_ONLY = table only; IDLE = neither.
table_occupied is a PLUGGABLE input. Sources, first that applies:
  1. --table-minutes FILE : jsonl rows {"minute": "HH:MM", "occupied": true|false}   (a separate detector lane writes this)
  2. --table-detector module:func : func(minute_start_epoch, {role: majority_label|None}) -> True|False|None
  3. built-in label rule, ONLY if the head-down labels of that day contain a label outside EMPTY_LABELS (otherwise the labels cannot say
     'occupied' and it is reported as unsupported with exactly what is missing). No detector is invented here.
While table_occupied is unsupported the states are VITALS_ONLY / IDLE only and no CASE intervals are emitted."""
import argparse, collections, importlib, json, os, re, sys
from datetime import datetime, timezone
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vitals_core as vc

HOME = os.path.expanduser("~")
OUT_ROOT = os.path.join(HOME, "eta-data/ot3-vitals")
FRAMES_ROOT = os.path.join(HOME, "eta-data/ot3-frames")
ROLES = ("head-diag", "head-down", "side")
EMPTY_LABELS = {"ceiling", "empty", "empty-table", "empty_table"}
TABLE_ROLE = "head-down"
VITALS_MIN_COVER_S = 30.0      # a minute counts as vitals_connected when a patient interval covers >= this many seconds of it
MERGE_GAP_MIN = 10             # CASE minutes separated by fewer non-CASE minutes than this merge into one case
MARK = ("<!-- case_state -->", "<!-- /case_state -->")


def day_epoch0(day): return datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=vc.IST).timestamp()


def load_frames(day, frames_root=FRAMES_ROOT):
    """-> ({role: {minute_index: Counter(label)}}, {role: total labelled-or-not rows}, {role: Counter(all labels incl None)}, notes)"""
    e0 = day_epoch0(day); per, tot, alll, notes = {}, {}, {}, []
    for role in ROLES:
        p = os.path.join(frames_root, role, day, "index.jsonl"); per[role] = collections.defaultdict(collections.Counter); tot[role] = 0; alll[role] = collections.Counter()
        if not os.path.exists(p): notes.append(f"{role}: no index.jsonl for {day}"); continue
        for line in open(p):
            try: r = json.loads(line)
            except ValueError: continue
            try: t = datetime.strptime(r["ts"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
            except (KeyError, ValueError): continue
            lab = r.get("label"); tot[role] += 1; alll[role][str(lab)] += 1
            if lab is not None: per[role][int((t - e0) // 60)][lab] += 1
        if not tot[role]: notes.append(f"{role}: index.jsonl empty")
    return per, tot, alll, notes


def majority(c): return c.most_common(1)[0][0] if c else None


def label_support(alll):
    seen = {l for l in alll.get(TABLE_ROLE, {}) if l != "None"}
    if not seen: return False, f"{TABLE_ROLE}: no labelled frames at all (labels seen: {dict(alll.get(TABLE_ROLE, {}))})"
    if seen <= EMPTY_LABELS:
        return False, (f"{TABLE_ROLE}: every labelled frame is in the empty set {sorted(EMPTY_LABELS)} (labels seen: {dict(alll[TABLE_ROLE])}); no label that means "
                       f"'patient on table' exists, so occupied cannot be derived from labels")
    return True, f"{TABLE_ROLE} labels seen: {dict(alll[TABLE_ROLE])}"


def vitals_minutes(patient, day):
    e0 = day_epoch0(day); cov = collections.Counter()
    for i in patient:
        a, b = i["t_start"], i["t_end"]
        for m in range(int((a - e0) // 60), int((b - e0) // 60) + 1):
            lo, hi = max(a, e0 + m * 60), min(b, e0 + (m + 1) * 60)
            if hi > lo: cov[m] += hi - lo
    return {m for m, s in cov.items() if s >= VITALS_MIN_COVER_S}


def intervals(flags, merge_gap):
    """flags: sorted list of minute indexes that are CASE -> [(start,end_incl)] merging gaps < merge_gap minutes."""
    out = []
    for m in flags:
        if out and m - out[-1][1] - 1 < merge_gap: out[-1][1] = m
        else: out.append([m, m])
    return out


def hm(m): return "%02d:%02d" % divmod(m, 60)


def run(day, out_root=OUT_ROOT, frames_root=FRAMES_ROOT, table_minutes=None, table_detector=None):
    dd = os.path.join(out_root, day)
    patient = [json.loads(l) for l in open(os.path.join(dd, "patient.jsonl"))] if os.path.exists(os.path.join(dd, "patient.jsonl")) else []
    per, tot, alll, notes = load_frames(day, frames_root)
    vit = vitals_minutes(patient, day)
    ok_labels, why = label_support(alll)
    ext = None
    if table_minutes:
        ext = {}
        for l in open(table_minutes):
            r = json.loads(l); ext[int(r["minute"][:2]) * 60 + int(r["minute"][3:5])] = r["occupied"]
    det = None
    if table_detector:
        mod, fn = table_detector.split(":"); det = getattr(importlib.import_module(mod), fn)
    source = "table-minutes file" if ext is not None else "detector plugin" if det else "frame labels" if ok_labels else "unsupported"
    e0 = day_epoch0(day); rows = []
    for m in range(1440):
        labs = {r: majority(per[r].get(m, collections.Counter())) for r in ROLES}
        if ext is not None: occ = ext.get(m)
        elif det: occ = det(e0 + m * 60, labs)
        elif ok_labels: occ = None if labs[TABLE_ROLE] is None else labs[TABLE_ROLE] not in EMPTY_LABELS
        else: occ = None
        v = m in vit
        state = ("CASE" if occ else "VITALS_ONLY") if v else ("TABLE_ONLY" if occ else "IDLE")
        rows.append({"minute": hm(m), "t_epoch": e0 + m * 60, "vitals_connected": v, "frames_label_majority": labs, "table_occupied": occ if source != "unsupported" else "unsupported",
                     "state": state})
    with open(os.path.join(dd, "case_state.jsonl"), "w") as f:
        for r in rows: f.write(json.dumps(r) + "\n")
    cases = intervals([i for i, r in enumerate(rows) if r["state"] == "CASE"], MERGE_GAP_MIN)
    case_out = [{"start": hm(a), "end": hm(b + 1), "minutes": b - a + 1, "case_minutes": sum(1 for r in rows[a:b + 1] if r["state"] == "CASE")} for a, b in cases]
    vint = intervals(sorted(vit), 1)
    vo = [{"start": hm(a), "end": hm(b + 1), "minutes": b - a + 1} for a, b in vint]
    counts = collections.Counter(r["state"] for r in rows)
    sj = {"day": day, "table_occupied_source": source, "table_occupied_support": why if source in ("unsupported", "frame labels") else source, "frames_notes": notes,
          "frames_rows": tot, "frames_labels": {r: dict(c) for r, c in alll.items()}, "state_minutes": dict(counts), "cases": case_out, "vitals_intervals": vo,
          "constants": {"EMPTY_LABELS": sorted(EMPTY_LABELS), "VITALS_MIN_COVER_S": VITALS_MIN_COVER_S, "MERGE_GAP_MIN": MERGE_GAP_MIN, "TABLE_ROLE": TABLE_ROLE}}
    json.dump(sj, open(os.path.join(dd, "case_state.json"), "w"), indent=1)
    L = [MARK[0], "## Case state (vitals x cameras)", "", f"table_occupied source: **{source}**" + (f" - {why}" if source == "unsupported" else ""),
         f"Frames rows: {tot}; notes: {'; '.join(notes) or 'none'}", f"Minutes by state: {dict(counts)}", ""]
    if source == "unsupported": L.append("States are VITALS_ONLY / IDLE only; no CASE can be declared until a table-occupied input exists (--table-minutes / --table-detector).")
    for c in case_out: L.append(f"- CASE {c['start']}-{c['end']} ({c['minutes']} min span, {c['case_minutes']} min both true): patient on the table and vitals connected; start = first minute both true")
    for v in vo: L.append(f"- VITALS interval {v['start']}-{v['end']} ({v['minutes']} min) {'(no CASE)' if not any(c['start'] <= v['start'] < c['end'] for c in case_out) else ''}".rstrip())
    if not case_out: L.append("- no CASE intervals")
    L += ["", MARK[1], ""]
    rp = os.path.join(dd, "RESULT.md"); txt = open(rp).read() if os.path.exists(rp) else f"# OT3 monitor vitals {day}\n\n"
    txt = re.sub(re.escape(MARK[0]) + r".*?" + re.escape(MARK[1]) + r"\n?", "", txt, flags=re.S).rstrip("\n") + "\n\n" + "\n".join(L)
    open(rp, "w").write(txt)
    return sj


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--day", required=True); ap.add_argument("--out-root", default=OUT_ROOT); ap.add_argument("--frames-root", default=FRAMES_ROOT)
    ap.add_argument("--table-minutes"); ap.add_argument("--table-detector")
    a = ap.parse_args()
    sj = run(a.day, a.out_root, a.frames_root, a.table_minutes, a.table_detector)
    print(json.dumps({k: sj[k] for k in ("table_occupied_source", "state_minutes", "cases", "vitals_intervals")}, indent=1))


if __name__ == "__main__":
    main()
