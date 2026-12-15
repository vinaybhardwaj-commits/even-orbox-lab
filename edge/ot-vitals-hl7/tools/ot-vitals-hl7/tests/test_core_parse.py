import os, sys, numpy as np
from conftest import FIX, DAY, jl
import vitals_core as vc

def recs(host): return vc.read_records(os.path.join(FIX, "raw", host, DAY, "raw-13.log"), host)

def test_mon_epoch_both_versions_read_as_ist():
    a = vc.mon_epoch("20261110130620000+0000"); b = vc.mon_epoch("20261110135606.0000+0000")
    assert vc.ist_str(a) == "2026-11-10 13:06:20" and vc.ist_str(b) == "2026-11-10 13:56:06"   # zone label ignored
    assert vc.mon_epoch("garbage") is None

def test_record_kinds_and_truncated_last_message():
    r = recs("pi")
    kinds = [x["kind"] for x in r]
    assert kinds.count("LISTEN") == 1 and kinds.count("CONNECT") == 2 and kinds.count("ERR") == 1
    msgs = [x for x in r if x["kind"] == "MSG"]
    assert msgs[-1]["truncated"] is True and not any(m["truncated"] for m in msgs[:-1])
    assert all(m["host"] == "pi" for m in msgs)

def test_proto_detection_1_0_and_1_2():
    protos = []
    for x in recs("pi"):
        if x["kind"] != "MSG" or x["truncated"]: continue
        m = vc.parse_message(x["text"]); chans, nums, _ = vc.split_obx(m)
        res = next((c["attrs"]["MDC_ATTR_NU_MSMT_RES"]["code"] for c in chans if "MDC_ATTR_NU_MSMT_RES" in c["attrs"]), None)
        protos.append(vc.proto_of(m["mon7"], res))
    assert "1.0" in protos and "1.2" in protos

def test_numeric_and_waveform_split_keeps_unknown_rows():
    x = next(r for r in recs("orbox3") if r["kind"] == "MSG" and "monitoring of patient" in r["text"])
    m = vc.parse_message(x["text"]); chans, nums, attrs = vc.split_obx(m)
    assert not chans and {n["name"] for n in nums} == {"MDC_PULS_OXIM_SAT_O2", "MDC_PULS_OXIM_PULS_RATE", "MDC_BLD_PERF_INDEX"}
    # an unknown numeric code is never dropped
    m2 = vc.parse_message("MSH|^~\\&|M|M|||2026||ORU^R01^ORU_R01|1|P|2.6\nOBX|1|NM|99999^MDC_FOO_BAR^MDC|1.3.1.99999|7|1^MDC_DIM_X^MDC|||||R")
    _, nums2, _ = vc.split_obx(m2); assert nums2[0]["name"] == "MDC_FOO_BAR"

def test_session_tracker_groups_connects_and_resets_on_listen():
    t = vc.SessionTracker("pi")
    mk = lambda k, ep, **kw: dict(kind=k, t_recv=ep, conn_no=None, **kw)
    s = [t.feed(mk("LISTEN", 0))["session"], t.feed(mk("CONNECT", 10))["session"], t.feed(mk("CONNECT", 10.5))["session"], t.feed(mk("CONNECT", 100))["session"]]
    assert s[1] == s[2] and s[0] != s[1] and s[3] != s[2]
    assert t.feed(dict(kind="MSG", t_recv=1, conn_no="1794299749-7"))["session"] == "pi:c1794299749-7"     # listener ids win
