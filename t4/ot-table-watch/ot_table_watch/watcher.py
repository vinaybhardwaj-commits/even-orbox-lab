"""One tick = gate -> (maybe) model look -> state machine -> events. Shared by backtest and live."""
import json
import os

from . import gate as G
from . import model as M
from . import notify
from .budget import Budget
from .common import DATA, IST, append_jsonl, ist_iso
from .state import Machine, PATIENT_ON, TABLE_EMPTY

ASK_CAMS = ("head-diag",)   # preferred; side alone is used when head-diag is blind (side has long gaps: optional)
OPTIONAL_CAMS = ("side", "head-down")
BLIND_ALERT_S = 300         # no usable head-diag picture this long -> one alert
CAP_LOOK_GAP_S = 1200       # after the daily cap: one look per 20 min so TABLE_EMPTY is not lost


def _hhmm(iso_or_dt):
    return iso_or_dt[11:16] if isinstance(iso_or_dt, str) else iso_or_dt.astimezone(IST).strftime("%H:%M")


class Watcher:
    def __init__(self, vision, budget, outdir=DATA, shadow=True, send=notify.send, use_gate=True, log=True, est_look_usd=0.01, restore=True):
        self.vision, self.budget, self.outdir, self.shadow, self.send = vision, budget, outdir, shadow, send
        self.gate, self.use_gate, self.log, self.est = G.Gate(), use_gate, log, est_look_usd
        self.counts, self.events, self.errors = {}, [], 0
        self.machine, self.blind_alerted, self.cap_alert_day, self.cap_look_t = Machine(), False, None, None
        self.last_good = None
        self.state_path, self._saved = os.path.join(outdir, "state.json"), None
        if restore and log:
            try:
                d = json.load(open(self.state_path))
                md = d.get("machine", {})
                # a hand-written or damaged state.json must not crash-loop the unit: wrong types -> first start
                if not isinstance(md, dict) or not isinstance(md.get("on_run", 0), int) or not isinstance(md.get("off_run", 0), int):
                    raise ValueError("bad machine in state.json")
                self.machine = Machine.from_dict(md)
                self.blind_alerted = bool(d.get("blind_alerted"))
                self.cap_alert_day, self.cap_look_t = d.get("cap_alert_day"), d.get("cap_look_t")
            except FileNotFoundError:
                pass
            except (OSError, ValueError, AttributeError, TypeError, KeyError) as e:
                self.machine = Machine()
                print("ot-table-watch: state.json unusable (%s), starting from UNKNOWN" % e, flush=True)

    def _w(self, fname, obj):
        if self.log:
            append_jsonl(os.path.join(self.outdir, fname), obj)

    def _save(self):
        if not self.log:
            return
        d = {"machine": self.machine.to_dict(), "blind_alerted": self.blind_alerted,
             "cap_alert_day": self.cap_alert_day, "cap_look_t": self.cap_look_t}
        if d == self._saved:
            return
        os.makedirs(self.outdir, exist_ok=True)
        tmp = self.state_path + ".tmp"
        json.dump(d, open(tmp, "w"))
        os.replace(tmp, self.state_path)
        self._saved = d

    def _alert(self, now, text, kind):
        """Send (one retry), and record sent/failed in events.jsonl. Shadow records ok=None and sends nothing."""
        ok = None
        if not self.shadow:
            ok = False
            for _ in range(2):
                try:
                    ok = bool(self.send(text))
                except Exception:  # noqa: BLE001
                    ok = False
                if ok:
                    break
        self._w("events.jsonl", {"ts": ist_iso(now), "event": "alert", "kind": kind, "text": text, "ok": ok, "shadow": self.shadow})

    def _skip(self, now, reason):
        self._w("looks.jsonl", {"ts": ist_iso(now), "event": "skipped", "reason": reason})

    def tick(self, now, frames, skipped=None):
        """now: aware datetime. frames: {cam: (name, jpeg_bytes)}. skipped: {cam: reason} for cameras the caller could not fetch.
        -> look dict or None (gate quiet / cap wait / nothing usable)."""
        ts = now.timestamp()
        why_not = dict(skipped or {})
        thumbs = {}
        for c, (n, b) in list(frames.items()):
            th = G.thumb(b)
            if th is None:
                why_not[c] = "undecodable:" + str(n)
            else:
                thumbs[c] = th
        if self.last_good is None:
            self.last_good = ts
        if "head-diag" in thumbs:
            self.last_good = ts
            if self.blind_alerted:
                self.blind_alerted = False
                self._alert(now, "OT3 table camera: picture back " + _hhmm(now), "camera_back")
        else:
            self._skip(now, "head-diag " + why_not.get("head-diag", "missing") + (" (side only)" if "side" in thumbs else ""))
            if not self.blind_alerted and ts - self.last_good >= BLIND_ALERT_S:
                self.blind_alerted = True
                from datetime import datetime
                self._alert(now, "OT3 table camera: no fresh picture since " + _hhmm(datetime.fromtimestamp(self.last_good, IST)), "camera_blind")
        rec = self._look(now, ts, frames, thumbs, why_not)
        self._save()
        return rec

    def _look(self, now, ts, frames, thumbs, why_not):
        for c, r in why_not.items():
            if c != "head-diag" and c in ("side", "head-down"):
                self._skip(now, c + " " + r)
        use = [c for c in ASK_CAMS + OPTIONAL_CAMS if c in thumbs]
        if not use or not (set(ASK_CAMS) | {"side"}) & set(use):
            return None                 # already logged as a head-diag skip
        if self.use_gate:
            ask, why = self.gate.should_ask(ts, thumbs)
            if not ask:
                return None
        else:
            why = "forced"
        if not self.budget.allow(self.est):
            day = self.budget.day()
            if self.cap_alert_day != day:
                self.cap_alert_day, self.cap_look_t = day, ts
                self._w("looks.jsonl", {"ts": ist_iso(now), "event": "cap_reached", "cap_usd": self.budget.cap, "spent_usd": self.budget.spent()})
                self._alert(now, "OT3 table watch paused: daily budget reached " + _hhmm(now), "cap")
                return None
            if self.cap_look_t is not None and ts - self.cap_look_t < CAP_LOOK_GAP_S:
                return None
            self.cap_look_t = ts
            why = "over_cap_20min"
        names = {c: frames[c][0] for c in use}
        rec = {"ts": ist_iso(now), "why": why, "frames": names, "model": getattr(self.vision, "model", None)}
        try:
            res, tin, tout = self.vision.look([frames[c] for c in use])
            cost = M.cost_of(tin, tout)
            self.budget.add(cost)
            rec.update(res, tokens_in=tin, tokens_out=tout, cost_usd=round(cost, 5))
        except M.ParseError as e:
            rec.update(table="cannot_tell", error="parse:" + str(e))
            self.errors += 1
            self.budget.add(self.est)   # the call was billed even though unusable; assumed average
        except Exception as e:  # noqa: BLE001
            rec.update(table="cannot_tell", error=type(e).__name__ + ":" + str(e)[:60])
            self.errors += 1
        self.gate.asked(ts, thumbs)
        self.counts[rec["table"]] = self.counts.get(rec["table"], 0) + 1
        self._w("looks.jsonl", rec)
        tr = self.machine.feed(rec["table"], tag=ist_iso(now), t=ts)
        if tr:
            frm, to, start = tr
            ev = {"ts": ist_iso(now), "since": start, "from": frm, "to": to, "frames": names, "model": rec["model"],
                  "cost_usd_today": round(self.budget.spent(), 4), "shadow": self.shadow}
            self.events.append(ev)
            self._w("events.jsonl", ev)
            if to == PATIENT_ON:
                self._w("cases.jsonl", {"patient_on": start, "table_empty": None})
            elif to == TABLE_EMPTY and frm == PATIENT_ON:
                self._w("cases.jsonl", {"patient_on": self.machine.on_since, "table_empty": start})
            if to in (PATIENT_ON, TABLE_EMPTY) and frm != "UNKNOWN":
                self._alert(now, ("OT3 patient on table since " if to == PATIENT_ON else "OT3 table empty since ") + _hhmm(start), to)
        return rec
