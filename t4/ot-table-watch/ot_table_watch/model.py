"""Model look through the t4 llm-pool gateway (ot_timeout.llm.PoolClient's endpoint, OpenAI-compatible, Sonnet 5.5 via Bedrock).
Images go as image_url data: URLs. Token is read from its file at call time; never logged."""
import base64
import json
import os
import re
import time
import urllib.error
import urllib.request

OT_TIMEOUT_DIR = os.path.expanduser(os.environ.get("OTW_OT_TIMEOUT_DIR", "~/wt/ot-timeout/tools/ot-timeout"))
PRICE_IN, PRICE_OUT = 3.0, 15.0   # USD per M tokens: ASSUMED Sonnet-class list price, not read from the gateway
LABELS = ("empty", "patient_on_table", "draped_surgery", "cleaning_or_setup", "cannot_tell")
YNC = ("yes", "no", "cannot_tell")

SYSTEM = (
    "You watch an operating-theatre table through fixed cameras and answer with ONE JSON object only, no prose, no code fence. "
    "Never identify anyone and never describe faces or bodies beyond what the table state needs.\n"
    'Keys: "table": one of empty | patient_on_table | draped_surgery | cleaning_or_setup | cannot_tell; '
    '"people_in_room": integer count of people visible; '
    '"patient_lines_visible": yes | no | cannot_tell (monitor leads, BP cuff or airway device on a patient); '
    '"confidence": number 0 to 1; "reason": one short sentence about the table only, using no double quote characters.\n'
    "empty = bare table, nobody lying on it, no surgery drapes. patient_on_table = a person lying on the table before or after surgery. "
    "draped_surgery = a draped patient with a surgical field. cleaning_or_setup = table being wiped, made up, moved or equipped without a patient. "
    "Use cannot_tell if the table is not clearly visible."
)
USER = "Frames follow, in order: {names}. They were taken within seconds of each other. Is a patient on the operating table?"


class ParseError(ValueError):
    pass


def _salvage(t):
    m = re.search(r'"table"\s*:\s*"(\w+)"', t)
    if not m:
        return None
    o = {"table": m.group(1)}
    for k, rx in (("people_in_room", r'"people_in_room"\s*:\s*(\d+)'), ("confidence", r'"confidence"\s*:\s*([0-9.]+)')):
        mm = re.search(rx, t)
        if mm:
            o[k] = int(mm.group(1)) if k == "people_in_room" else mm.group(2 - 1)
    mm = re.search(r'"patient_lines_visible"\s*:\s*"(\w+)"', t)
    if mm:
        o["patient_lines_visible"] = mm.group(1)
    mm = re.search(r'"reason"\s*:\s*"(.*)', t, re.S)
    if mm:
        o["reason"] = mm.group(1).rstrip('"} \n')
    return o


def parse_look(text):
    """Strict-ish parse of the model's answer -> dict; raises ParseError on anything unusable."""
    if not isinstance(text, str):
        raise ParseError("not text")
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    if not t.startswith("{"):
        m = re.search(r"\{.*\}", t, re.S)
        if not m:
            raise ParseError("no object")
        t = m.group(0)
    try:
        o = json.loads(t)
    except ValueError as e:
        o = _salvage(t)   # e.g. unescaped quotes inside "reason"
        if o is None:
            raise ParseError("bad json: " + re.sub(r"\s+", " ", t)[:120]) from e
    if not isinstance(o, dict):
        raise ParseError("not an object")
    if o.get("table") not in LABELS:
        raise ParseError("bad table")
    pl = o.get("patient_lines_visible", "cannot_tell")
    if pl not in YNC:
        pl = "cannot_tell"
    try:
        conf = float(o.get("confidence", 0))
    except (TypeError, ValueError):
        conf = 0.0
    if not (conf == conf):
        conf = 0.0
    n = o.get("people_in_room")
    n = n if isinstance(n, int) and not isinstance(n, bool) and 0 <= n <= 50 else None
    return {"table": o["table"], "people_in_room": n, "patient_lines_visible": pl,
            "confidence": max(0.0, min(1.0, conf)), "reason": str(o.get("reason", ""))[:200]}


def cost_of(tin, tout):
    return (tin * PRICE_IN + tout * PRICE_OUT) / 1e6


class PoolVision:
    def __init__(self, timeout=120):
        import sys
        sys.path.insert(0, OT_TIMEOUT_DIR)
        from ot_timeout import config as C
        self.url, self.token_file, self.model, self.caller = C.POOL_URL.rstrip("/"), C.POOL_TOKEN_FILE, C.MODEL_ALIAS, "ot-table-watch"
        self.timeout = timeout

    def look(self, frames):
        """frames: list of (name, jpeg_bytes). -> (parsed dict, tokens_in, tokens_out). Raises ParseError / RuntimeError."""
        content = [{"type": "text", "text": USER.format(names=", ".join(n for n, _ in frames))}]
        for _, b in frames:
            content.append({"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(b).decode()}})
        body = json.dumps({"model": self.model, "max_tokens": 2000, "messages": [
            {"role": "system", "content": SYSTEM}, {"role": "user", "content": content}]}).encode()
        last = None
        for attempt in range(2):
            try:
                tok = open(self.token_file).read().strip()
                req = urllib.request.Request(self.url + "/v1/chat/completions", data=body, method="POST", headers={
                    "Authorization": "Bearer " + tok, "Content-Type": "application/json", "X-LLM-Pool-Caller": self.caller})
                with urllib.request.urlopen(req, timeout=self.timeout) as r:
                    raw = json.loads(r.read())
                u = raw.get("usage") or {}
                return parse_look(raw["choices"][0]["message"]["content"]), int(u.get("prompt_tokens") or 0), int(u.get("completion_tokens") or 0)
            except urllib.error.HTTPError as e:
                last = f"http {e.code}"
                if e.code not in (429, 500, 502, 503, 504):
                    break
            except (urllib.error.URLError, TimeoutError, OSError, KeyError, ValueError) as e:
                if isinstance(e, ParseError):
                    raise
                last = type(e).__name__
            time.sleep(3)
        raise RuntimeError(last or "model call failed")
