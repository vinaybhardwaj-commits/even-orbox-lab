"""Send the cut FLACs to Sarvam (saaras:v4 codemix, through the ot-drain client) and to the Mini eta-router. Stdlib only on this side
(runs in ~/.venv-sarvam, which has requests + google-auth but no numpy).

Ledger: <ledger_dir>/send.jsonl, one row per attempt, no transcript text. Sarvam spend per IST day is the sum of est_inr of ok rows
(INR 0.49/min, same estimator as ot-drain, but its OWN ledger and cap). Responses are stored raw next to the audio:
<seg>/<mic>.sarvam.json and <seg>/<mic>.mini.json. Nothing is ever deleted or overwritten."""
import datetime as dt
import json
import os
import subprocess
import time

import mm_plan as P
from mm_plan import ot_send

MAX_FAILED_RUNS = 3
MINI_AFTER_IST = "21:30"
MINI_HOST = os.environ.get("MM_MINI_HOST", "")  # empty = the t4 router twin on 127.0.0.1:8083 (8 Nov amendment); "mini" = ssh to the Mini
MINI_URL = "http://127.0.0.1:8083/route"


def flac_to_wav_bytes(path):
    """FLAC -> 16-bit mono 16 kHz WAV bytes (what the Sarvam gateway and the Mini router get)."""
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", "16000", "-f", "wav", "-"], capture_output=True,
                       timeout=300)
    if r.returncode != 0:
        raise RuntimeError("ffmpeg_wav_failed")
    return r.stdout


def now_utc():
    return dt.datetime.now(dt.timezone.utc)


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (t.microsecond // 1000)


def append(path, obj):
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(fd, (json.dumps(obj, separators=(",", ":")) + "\n").encode())
    finally:
        os.close(fd)


def write_private(path, obj):
    tmp = path + ".part"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f, indent=1)
    os.rename(tmp, path)


class Ledger:
    def __init__(self, ledger_dir):
        self.path = os.path.join(ledger_dir, "send.jsonl")

    def rows(self):
        return P.read_jsonl(self.path)

    def spent(self, day, engine="sarvam"):
        return sum(r.get("est_inr", 0.0) for r in self.rows() if r.get("ok") and r.get("engine") == engine and r.get("day_ist") == day)

    def fails(self, seg_id, mic, engine):
        return sum(1 for r in self.rows() if not r.get("ok") and r.get("seg_id") == seg_id and r.get("mic") == mic
                   and r.get("engine") == engine)


def audio_seconds(seg_dir, mic):
    try:
        with open(os.path.join(seg_dir, mic + ".cut.json")) as f:
            return float(json.load(f)["block_s"])
    except (OSError, ValueError, KeyError):
        return 0.0


def todo(out_root, engine, mics=None):
    """[(seg_id, mic, flac_path, resp_path)] for every cut FLAC without a stored response, time-ordered by seg dir listing."""
    res = []
    if not os.path.isdir(out_root):
        return res
    for seg in sorted(os.listdir(out_root)):
        d = os.path.join(out_root, seg)
        if not os.path.isdir(d) or seg in ("ledger",):
            continue
        for fn in sorted(os.listdir(d)):
            if not fn.endswith(".flac"):
                continue
            mic = fn[:-5]
            if mics and mic not in mics:
                continue
            resp = os.path.join(d, "%s.%s.json" % (mic, engine))
            if not os.path.exists(resp):
                res.append((seg, mic, os.path.join(d, fn), resp))
    return res


def run_sarvam(out_root, ledger_dir, day, cap, post_fn, wav_fn, mics=None, sleep=time.sleep, limit=None, only_segs=None):
    """-> summary dict. Stops (no more requests) when the next send would take the day's Sarvam spend over `cap` INR."""
    led = Ledger(ledger_dir)
    spent = led.spent(day)
    sent = failed = skipped = 0
    stopped = False
    for seg, mic, flac, resp_path in todo(out_root, "sarvam", mics):
        if only_segs is not None and seg not in only_segs:
            continue
        if limit is not None and sent >= limit:
            break
        if led.fails(seg, mic, "sarvam") >= MAX_FAILED_RUNS:
            skipped += 1
            continue
        block_s = audio_seconds(os.path.dirname(flac), mic)
        est = round(ot_send.est_inr(block_s), 4)
        if spent + est > cap + 1e-9:
            stopped = True
            append(led.path, {"ts_utc": iso(now_utc()), "event": "daily_cap_stop", "engine": "sarvam", "day_ist": day,
                              "cum_inr": round(spent, 4), "next": "%s/%s" % (seg, mic), "cap_inr": cap})
            break
        started = now_utc()
        r = ot_send.send_block(post_fn, wav_fn(flac), sleep=sleep)
        row = {"ts_utc": iso(started), "day_ist": day, "seg_id": seg, "mic": mic, "engine": "sarvam", "block_s": block_s,
               "est_inr": est if r["ok"] else 0.0, "ok": r["ok"], "http_status": r["http_status"], "attempts": r["attempts"],
               "error": r["error"], "model": ot_send.STT_MODEL, "mode": ot_send.STT_MODE_DEFAULT}
        if r["ok"]:
            write_private(resp_path, {"engine": "sarvam", "model": ot_send.STT_MODEL, "mode": ot_send.STT_MODE_DEFAULT,
                                      "sent_utc": iso(started), "response": r["resp"]})
            spent += est
            sent += 1
        else:
            failed += 1
        append(led.path, row)
    return {"sent": sent, "failed": failed, "skipped_given_up": skipped, "stopped": stopped, "spent_inr": round(spent, 4)}


def mini_allowed(now, after=MINI_AFTER_IST):
    t = now.astimezone(P.IST)
    h, m = (int(x) for x in after.split(":"))
    return (t.hour, t.minute) >= (h, m)


def mini_post(wav, timeout=600):
    """POST the clip to the Mini router over ssh (stdin -> curl locally on the Mini; nothing is stored there). -> (status, json|None, err)."""
    curl = "curl -s -m %d -w '\\n%%{http_code}' -F 'file=@-;filename=clip.wav;type=audio/wav' -F translate=false %s" % (timeout, MINI_URL)
    cmd = ["ssh", "-o", "ConnectTimeout=15", "-o", "BatchMode=yes", MINI_HOST, curl] if MINI_HOST else ["sh", "-c", curl]
    p = subprocess.run(cmd, input=wav, capture_output=True, timeout=timeout + 60)
    if p.returncode != 0:
        return None, None, "ssh_rc_%d" % p.returncode
    body, _, code = p.stdout.decode("utf-8", "replace").rpartition("\n")
    try:
        status = int(code.strip())
    except ValueError:
        return None, None, "no_status"
    if not 200 <= status < 300:
        return status, None, "http_%d" % status
    try:
        return status, json.loads(body), None
    except ValueError:
        return status, None, "bad_json"


def run_mini(out_root, ledger_dir, day, post_fn, wav_fn, now=None, mics=None, force_hours=False, limit=None, only_segs=None):
    """Mini router sends; refused before 21:30 IST unless force_hours (the test)."""
    now = now or now_utc()
    if MINI_HOST and not force_hours and not mini_allowed(now):  # the 21:30 rule only protects the Mini; the t4 twin runs at any hour
        return {"sent": 0, "failed": 0, "skipped_given_up": 0, "refused": "before_%s_ist" % MINI_AFTER_IST}
    led = Ledger(ledger_dir)
    sent = failed = skipped = 0
    for seg, mic, flac, resp_path in todo(out_root, "mini", mics):
        if only_segs is not None and seg not in only_segs:
            continue
        if limit is not None and sent >= limit:
            break
        if led.fails(seg, mic, "mini") >= MAX_FAILED_RUNS:
            skipped += 1
            continue
        started = now_utc()
        try:
            status, resp, err = post_fn(wav_fn(flac))
        except (OSError, subprocess.SubprocessError) as e:
            status, resp, err = None, None, type(e).__name__
        ok = resp is not None
        append(led.path, {"ts_utc": iso(started), "day_ist": day, "seg_id": seg, "mic": mic, "engine": "mini",
                          "block_s": audio_seconds(os.path.dirname(flac), mic), "est_inr": 0.0, "ok": ok, "http_status": status,
                          "error": err})
        if ok:
            write_private(resp_path, {"engine": "mini-router", "sent_utc": iso(started), "response": resp})
            sent += 1
        else:
            failed += 1
    return {"sent": sent, "failed": failed, "skipped_given_up": skipped}
