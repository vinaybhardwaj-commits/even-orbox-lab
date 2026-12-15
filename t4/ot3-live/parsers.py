"""Parsers for the OT3 live board: Mindray monitor (pi raw-HH.log) and WATO ventilator (orbox3 tcp1550.raw) HL7 tails.
Both files hold marker lines '### <date> <time> <epoch> ...' (box receive time) followed by one HL7 message. Only numeric/state OBX are read; waveforms are never kept."""
import re

MARK = re.compile(rb"^### (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (\d+(?:\.\d+)?)", re.M)

MON_CODES = {
    "hr": ("MDC_ECG_HEART_RATE", "MDC_ECG_CARD_BEAT_RATE"),
    "spo2": ("MDC_PULS_OXIM_SAT_O2",),
    "pulse": ("MDC_PULS_OXIM_PULS_RATE",),
    "nibp_sys": ("MDC_PRESS_BLD_NONINV_SYS", "MDC_PRESS_CUFF_SYS"),
    "nibp_dia": ("MDC_PRESS_BLD_NONINV_DIA", "MDC_PRESS_CUFF_DIA"),
    "nibp_mean": ("MDC_PRESS_BLD_NONINV_MEAN", "MDC_PRESS_CUFF_MEAN"),
    "rr": ("MDC_CO2_RESP_RATE", "MDC_TTHOR_RESP_RATE", "MDC_PULS_OXIM_PLETH_RESP_RATE"),
    "etco2": ("MDC_CONC_AWAY_CO2_ET", "MDC_AWAY_CO2_ET"),
    "fico2": ("MDC_CONC_AWAY_CO2_INSP",),
    "pi": ("MDC_BLD_PERF_INDEX",),
    "temp": ("MDC_TEMP", "MDC_TEMP_BODY", "MDC_TEMP_ORAL", "MDC_TEMP_RECT", "MDC_TEMP_SKIN", "MDC_TEMP_TYMP", "MDC_TEMP_ESOPH", "MDC_TEMP_CORE"),
}
_MON_BY_CODE = {c: (k, i) for k, cs in MON_CODES.items() for i, c in enumerate(cs)}  # i = preference rank

VENT_CODES = {
    "rate": "MDC_VENT_RESP_RATE", "vt_insp": "MDC_VOL_AWAY_TIDAL_INSP", "vt_exp": "MDC_VOL_AWAY_TIDAL_EXP",
    "mv": "MDC_VOL_MINUTE_AWAY", "ppeak": "MDC_VENT_PRESS_MAX", "pplat": "MDC_PRESS_RESP_PLAT",
    "pmean": "MDC_PRESS_AWAY_INSP_MEAN", "peep": "MDC_VENT_PRESS_AWAY_END_EXP_POS", "ie": "MDC_RATIO_IE",
    "compl": "MDC_COMPL_LUNG", "resist": "MDC_RES_AWAY",
    "fio2": "MDC_CONC_AWAY_O2_INSP", "eto2": "MDC_CONC_AWAY_O2_ET", "fico2": "MDC_CONC_AWAY_CO2_INSP", "etco2": "MDC_CONC_AWAY_CO2_ET",
    "n2o_insp": "MDC_CONC_AWAY_N2O_INSP", "n2o_et": "MDC_CONC_AWAY_N2O_ET",
    "agent_insp": "MDC_CONC_AWAY_AGENT_INSP", "agent_et": "MDC_CONC_AWAY_AGENT_ET", "mac": "MDC_CONC_MAC",
}
_VENT_BY_CODE = {v: k for k, v in VENT_CODES.items()}
_STATE_WORD = {"MDC_EVT_STAT_STANDBY": "Standby", "MDC_EVT_STAT_RUNNING": "Running"}
_MODE_WORD = {"MNDRY_VENT_MODE_MANUAL": "Manual", "MNDRY_VENT_MODE_VCV": "VCV", "MNDRY_VENT_MODE_PCV": "PCV", "MNDRY_VENT_MODE_SIMV_VC": "SIMV-VC",
              "MNDRY_VENT_MODE_SIMV_PC": "SIMV-PC", "MNDRY_VENT_MODE_PSV": "PSV", "MNDRY_VENT_MODE_PRVC": "PRVC", "MNDRY_VENT_MODE_SPONT": "Spontaneous"}


def blocks(data: bytes):
    """Yield (epoch_float, message_bytes) per marker. The first block of a tail may be cut at the front: it is skipped unless it starts at a marker."""
    ms = list(MARK.finditer(data))
    for i, m in enumerate(ms):
        end = ms[i + 1].start() if i + 1 < len(ms) else len(data)
        yield float(m.group(3)), data[m.end():end]


def obx_rows(msg: bytes):
    """Yield (code, type, value, unit_name) for OBX segments; segments split on \\r or \\n."""
    for seg in re.split(rb"[\r\n\x0b\x1c]+", msg):
        if not seg.startswith(b"OBX|"):
            continue
        f = seg.split(b"|")
        if len(f) < 7:
            continue
        idp = f[3].split(b"^")
        if len(idp) < 2:
            continue
        unit = f[6].split(b"^")
        yield idp[1].decode("latin1"), f[2].decode("latin1"), f[5].decode("latin1", "replace"), (unit[1].decode("latin1") if len(unit) > 1 else "")


def _num(v):
    try:
        return float(v)
    except ValueError:
        return None


UNIT = {"MDC_DIM_MMHG": "mmHg", "MDC_DIM_BEAT_PER_MIN": "/min", "MDC_DIM_PERCENT": "%", "MDC_DIM_RESP_PER_MIN": "/min", "MDC_DIM_MILLI_L": "mL",
        "MDC_DIM_L_PER_MIN": "L/min", "MDC_DIM_CM_H2O": "cmH2O", "MDC_DIM_MILLI_L_PER_CM_H2O": "mL/cmH2O", "MDC_DIM_CM_H2O_PER_L_PER_SEC": "cmH2O/L/s",
        "MDC_DIM_DEGC": "°C", "MDC_DIM_DEG_CEL": "°C"}


def parse_monitor(data: bytes):
    """-> {key: {"v": float, "unit": str, "t": epoch(box receive), "code": str}} latest per key; also "_last": epoch of last block with a numeric."""
    out, last = {}, None
    for t, msg in blocks(data):
        rank_here = {}
        for code, typ, val, unit in obx_rows(msg):
            if typ != "NM" or code not in _MON_BY_CODE:
                continue
            v = _num(val)
            if v is None:
                continue
            key, rank = _MON_BY_CODE[code]
            if key in rank_here and rank_here[key] < rank:
                continue
            rank_here[key] = rank
            prev = out.get(key)
            if prev and prev["t"] == t and prev["rank"] < rank:
                continue
            out[key] = {"v": v, "unit": UNIT.get(unit, unit), "t": t, "code": code, "rank": rank}
        if rank_here:
            last = t
    for d in out.values():
        d.pop("rank", None)
    if last is not None:
        out["_last"] = last
    return out


def parse_vent(data: bytes):
    """-> {"state","mode","vals":{key:{v,unit}},"t": epoch of the newest message, "t_vals"} from the newest message that has them; state/mode from the newest message carrying them."""
    res = {"state": None, "mode": None, "vals": {}, "t": None, "t_vals": None}
    for t, msg in blocks(data):
        if b"OBX|" not in msg:
            continue
        res["t"] = t
        vals = {}
        for code, typ, val, unit in obx_rows(msg):
            if code == "MDC_EVT_STAT_DEV":
                m = re.search(r"\^(MDC_EVT_STAT_\w+)\^", val)
                if m:
                    res["state"] = _STATE_WORD.get(m.group(1), m.group(1))
            elif code == "MDC_VENT_MODE":
                m = re.search(r"\^(MNDRY_VENT_MODE_\w+)\^", val)
                if m:
                    res["mode"] = _MODE_WORD.get(m.group(1), m.group(1).replace("MNDRY_VENT_MODE_", ""))
            elif code in _VENT_BY_CODE:
                k = _VENT_BY_CODE[code]
                if typ == "SN":
                    p = val.split("^")
                    vals[k] = {"v": ":".join(x for x in p[1:] if x != ":" and x) if len(p) > 3 else val, "unit": ""}
                else:
                    v = _num(val)
                    if v is not None:
                        vals[k] = {"v": v, "unit": UNIT.get(unit, unit)}
        if vals:
            res["vals"].update(vals)      # a tail may end inside a message: merge, newest wins
            res["t_vals"] = t
    return res


WAVE_CODES = {"MDC_ECG_ELEC_POTL_II": "ecg", "MDC_PULS_OXIM_PLETH": "pleth", "MDC_CONC_AWAY_CO2": "co2"}


def wave_blocks(data: bytes):
    """-> list of (t, channel, rate_hz, resolution, [numbers]) for the monitor waveform channels shown on the board, in file order."""
    out = []
    for t, msg in blocks(data):
        if b"|NA|" not in msg:
            continue
        cur = None
        for code, typ, val, unit in obx_rows(msg):
            if typ == "NA" and code in WAVE_CODES:
                try:
                    cur = [t, WAVE_CODES[code], None, 1.0, [float(x) for x in val.split("^") if x not in ("", "32767")]]
                except ValueError:
                    cur = None
                    continue
                out.append(cur)
            elif typ == "NA":
                cur = None
            elif cur is not None and code == "MDC_ATTR_SAMP_RATE":
                cur[2] = _num(val)
            elif cur is not None and code == "MDC_ATTR_NU_MSMT_RES":
                cur[3] = _num(val) or 1.0
    return [tuple(x) for x in out if x[2]]
