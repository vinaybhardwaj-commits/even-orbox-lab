import os, shutil, sys
import pytest
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE)); sys.path.insert(0, os.path.join(os.path.dirname(HERE), "listener"))
FIX = os.path.join(HERE, "fixtures")
DAY = "2026-11-10"

@pytest.fixture(scope="session")
def parsed(tmp_path_factory):
    import vitals_parse
    out = str(tmp_path_factory.mktemp("out"))
    d = vitals_parse.run(DAY, raw_root=os.path.join(FIX, "raw"), out_root=out)
    return out, d

def jl(path):
    import json
    return [json.loads(l) for l in open(path)]


# ---------- synthetic raw-log builders (tests only) ----------
EPOCH0 = 1794249000.0       # 2026-11-10 00:00:00 IST

def hms(t):
    import vitals_core as vc
    return vc.ist_str(t)

def alarm_msg(ctrl, name, code, phase, filler, parent=None, t=0, mon_off=-8, prio="PN", typ="SA", proto="1.0"):
    import vitals_core as vc
    ts = vc.ist_str(t + mon_off).replace("-", "").replace(":", "").replace(" ", "")
    ts = ts + ("000+0000" if proto == "1.0" else ".0000+0000")
    par = "|" * 22 + "^%s&MINDRAY_&00A037000000&EUI-64" % parent if parent else ""
    st = "active" if phase == "start" else "inactive"
    return "\n".join([f"MSH|^~\\&|MINDRAY_^00A037000000^EUI-64|MINDRAY|||{ts}||ORU^R40^ORU_R40|{ctrl}|P|2.6|||AL|NE||UNICODE UTF-8|||IHE_PCD_ACM_001^IHE PCD^1^ISO",
                      "PID|||^^^Hospital^PI||^^^^^^L|||||unknownrace", "PV1||I",
                      f"OBR|1||{filler}^MINDRAY_^00A037000000^EUI-64|196616^MDC_EVT_ALARM^MDC|||{ts[:14]}+0000{par}",
                      f"OBX|1|CWE|196616^MDC_EVT_ALARM^MDC|1.7.0.{code}.1|{code}^{name}^MDC|||A~{prio}~{typ}|||R|||{ts[:14]}+0000",
                      f"OBX|2|CWE|68480^MDC_ATTR_ALERT_SOURCE^MDC|1.7.0.{code}.2|69953^MDC_DEV_MON_PT_PHYSIO_MULTI_PARAM_MDS^MDC||||||R",
                      f"OBX|3|ST|68481^MDC_ATTR_EVENT_PHASE^MDC|1.7.0.{code}.3|{phase}||||||R", f"OBX|4|ST|68482^MDC_ATTR_ALARM_STATE^MDC|1.7.0.{code}.4|{st}||||||R",
                      f"OBX|5|ST|68484^MDC_ATTR_ALARM_PRIORITY^MDC|1.7.0.{code}.6|{prio}||||||R", f"OBX|6|ST|68485^MDC_ATTR_ALERT_TYPE^MDC|1.7.0.{code}.7|{typ}||||||R"])

def numerics_msg(ctrl, t, spo2=None, pr=None, mon_off=-8, extra=(), proto="1.0"):
    import vitals_core as vc
    ts = vc.ist_str(t + mon_off).replace("-", "").replace(":", "").replace(" ", "") + ("" if proto == "1.0" else ".0000") + "+0000"
    rows = []
    for nm, code, v in ([("MDC_PULS_OXIM_SAT_O2", 150456, spo2)] if spo2 is not None else []) + ([("MDC_PULS_OXIM_PULS_RATE", 149530, pr)] if pr is not None else []) + list(extra):
        rows.append(f"OBX|{len(rows)+1}|NM|{code}^{nm}^MDC|1.3.1.{code}|{v}|262688^MDC_DIM_PERCENT^MDC|||||R|||{ts}")
    return "\n".join([f"MSH|^~\\&|MINDRAY_^00A037000000^EUI-64|MINDRAY|||{ts}||ORU^R01^ORU_R01|{ctrl}|P|2.6", "PID|||^^^Hospital^PI||^^^^^^L|||||unknownrace", "PV1||I",
                      f"OBR|1|{ctrl}^M|{ctrl}^M|182777000^monitoring of patient^SCT|||{ts}"] + rows)

def write_raw(root, host, day, events):
    """events: [(epoch, kind, rest, body)] -> root/host/day/raw-HH.log (grouped by hour, file order = event order)."""
    import vitals_core as vc, collections
    by = collections.defaultdict(list)
    for t, kind, rest, body in events:
        hh = vc.ist_str(t)[11:13]
        hdr = f"### {vc.ist_str(t)} {t:.3f} {kind}" + (f" {rest}" if rest else "")
        by[hh].append("\n" + hdr + "\n" + (body + "\n" if body else ""))
    d = os.path.join(root, host, day); os.makedirs(d, exist_ok=True)
    for hh, recs in by.items(): open(os.path.join(d, f"raw-{hh}.log"), "w").write("".join(recs))

def msg_ev(t, text, conn=None):
    return (t, "MSG", f"{len(text.encode())+1}" + (f" conn={conn}" if conn else ""), text)
