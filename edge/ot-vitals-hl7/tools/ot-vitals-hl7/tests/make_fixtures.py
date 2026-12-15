"""Cut the test fixtures from the real 2026-11-10 raw logs (pulled to ~/eta-data/ot3-vitals/raw). The repo is public, so every PID and PV1 segment is
blanked (sanitize(): every PID field after PID-1, all PV1 fields after PV1-2; the header byte count is fixed up if that changed anything). Today nothing
changes because no patient was attached. Nothing else is stripped or edited
except: the truncated message is a real message cut short, and one pi record duplicates an orbox3 message (cross-host de-dup case).
Run once; the outputs are committed under fixtures/."""
import os, re, sys
RAW = os.path.expanduser("~/eta-data/ot3-vitals/raw"); OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
def recs(host, hh):
    t = open(f"{RAW}/{host}/2026-11-10/raw-{hh}.log", "rb").read().decode("utf-8", "replace")
    return re.split(r"(?m)^(?=### )", t)          # keeps the '### ' header with its body
def sel(rs, pred, n=1, start=0):
    return [r for r in rs if pred(r)][start:start + n]
hdr = lambda r: r.split("\n", 1)[0]
orb, pi = recs("orbox3", "13"), recs("pi", "13")
is_msg = lambda r: " MSG " in hdr(r)
num = lambda r: is_msg(r) and "monitoring of patient" in r
wave = lambda r: is_msg(r) and "CONTINUOUS WAVEFORM" in r
alarm = lambda r: is_msg(r) and "ORU^R40" in r
orb_listen = sel(orb, lambda r: " LISTEN " in hdr(r), 1)
orb_conn = sel(orb, lambda r: " CONNECT " in hdr(r), 2)
orb_err = sel(orb, lambda r: " ERR " in hdr(r) or " CLOSE " in hdr(r), 2)
orb_num = sel(orb, num, 6)                                   # 1.0 numerics: 6 consecutive reports (SpO2/PR/PI)
orb_ecg = sel(orb, lambda r: wave(r) and "ECG_ELEC_POTL_I^" in r, 1)   # ECG 500 Hz, all 32767
pi_wave = sel(pi, lambda r: wave(r) and "PULS_OXIM_PLETH" in r and "CONC_AWAY_CO2" in r, 2, 100)   # PLETH 60 Hz + CO2 40 Hz
pi_conn = sel(pi, lambda r: " CONNECT " in hdr(r), 2)
pi_err = sel(pi, lambda r: " ERR " in hdr(r), 2)
pi_alarm = sel(pi, alarm, 5)                                 # starts + the STAT_OFF end (13:55:18)
pi_num12 = [r for r in pi if num(r) and "PLETH_RESP_RATE" in r][:6]    # 1.2 numerics (MSH-7 with dotted fraction, extra resp rate)
pi_num10 = sel(pi, num, 6)
pi_listen = sel(pi, lambda r: " LISTEN " in hdr(r), 2)
dup = orb_num[0].replace(re.search(r" (\d+\.\d+) MSG", hdr(orb_num[0])).group(1), "1794296001.700")   # same message, later receipt stamp
big = pi_wave[0]; cut = big[: int(len(big) * 0.55)]          # real waveform message cut mid-way (listener died / file read while writing)
def sanitize(rec):
    """Blank patient identity: every PID field after PID-1 and every PV1 field after PV1-2. Fix 'MSG <n>' if the body length changed."""
    head, _, body = rec.partition("\n")
    if " MSG " not in head or not body: return rec
    out = []
    for line in body.split("\n"):
        f = line.split("|")
        if f[0] == "PID": f = f[:2] + [""] * (len(f) - 2)          # every field after PID-1 (ids and repeats, name, DOB, sex, address, phone, ...)
        elif f[0] == "PV1": f = f[:3] + [""] * (len(f) - 3)
        out.append("|".join(f))
    new = "\n".join(out)
    if new == body: return rec
    was_complete = int(head.split()[5]) == len(body.rstrip("\n").encode()) + 1          # a deliberately cut message keeps its declared count
    if not was_complete: return head + "\n" + new
    return re.sub(r"( MSG )\d+", lambda m: m.group(1) + str(len(new.rstrip("\n").encode()) + 1), head, 1) + "\n" + new
def w(host, recs_):
    recs_ = [sanitize(r) for r in recs_]
    d = f"{OUT}/raw/{host}/2026-11-10"; os.makedirs(d, exist_ok=True)
    open(f"{d}/raw-13.log", "w", encoding="utf-8").write("".join(r if r.endswith("\n") else r + "\n" for r in recs_))
w("orbox3", orb_listen + orb_conn[:1] + orb_num + orb_ecg + orb_err[:2])
w("pi", pi_listen[:1] + pi_conn[:1] + pi_num10[:2] + pi_num12 + pi_alarm + pi_wave[:1] + pi_err[:1] + [dup] + pi_conn[1:] + [cut])
print("ok", {k: len(v) for k, v in dict(orb_num=orb_num, pi_alarm=pi_alarm, pi_num12=pi_num12, pi_wave=pi_wave).items()})
