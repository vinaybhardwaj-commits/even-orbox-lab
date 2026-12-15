#!/usr/bin/env python3
"""tape_vault_push.py — ruling 373: durable vault copy of the pulled tape chunks (lab-mover). Uses the SAME ingest Worker and token file as vault-push.py
(token read from its 0600 file, never printed, never argv) but a different route shape: PUT /v1/obj/tapes/<room_id>/<ist_date>/<name>.webm with
Content-Type audio/webm and x-content-sha256 = sha256 of the body (Worker recomputes, 422 on mismatch). Write-once: 200 identical, 409 different (alerted, never overwritten).
Only files listed in ~/eta-data/tapes/manifest.jsonl, and only when the file's sha256 equals the manifest's. Own ledger ~/.local/state/lab-vault/tapes-ledger.db.
Respects the operator switch ~/.local/state/lab-vault/HOLD (nothing leaves the box while it exists). Usage: tape_vault_push.py [--status] [--limit N]"""
import argparse, hashlib, json, os, sqlite3, sys, time, urllib.error, urllib.request
from pathlib import Path
H = Path.home(); ROOT = H / "eta-data/tapes"; STATE = H / ".local/state/lab-vault"
URL = os.environ.get("LAB_INGEST_URL", "https://eta-lab-ingest.vinay-bhardwaj.workers.dev").rstrip("/")
TOKEN = Path(os.environ.get("LAB_INGEST_TOKEN_FILE", H / ".claude/secrets/lab_ingest"))
def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): h.update(b)
    return h.hexdigest()
def put(key, path, digest):
    req = urllib.request.Request(f"{URL}/v1/obj/{key}", data=path.read_bytes(), method="PUT",
        headers={"Authorization": f"Bearer {TOKEN.read_text().strip()}", "Content-Type": "audio/webm", "x-content-sha256": digest, "User-Agent": "eta-lab-vault-push/1"})
    try:
        with urllib.request.urlopen(req, timeout=180) as r: return r.status, r.read().decode()[:300]
    except urllib.error.HTTPError as e: return e.code, e.read().decode(errors="replace")[:300]
    except Exception as e: return 0, f"{type(e).__name__}: {e}"
def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--status", action="store_true"); ap.add_argument("--limit", type=int, default=0); a = ap.parse_args()
    STATE.mkdir(parents=True, exist_ok=True)
    if (STATE / "HOLD").exists() and not a.status: print(json.dumps({"held": True})); return 1
    con = sqlite3.connect(STATE / "tapes-ledger.db", timeout=30)
    con.executescript("CREATE TABLE IF NOT EXISTS pushed(key TEXT PRIMARY KEY, sha256 TEXT, size INT, http INT, at TEXT);"
                      "CREATE TABLE IF NOT EXISTS problems(key TEXT PRIMARY KEY, http INT, detail TEXT, at TEXT);")
    rows = [json.loads(l) for l in open(ROOT / "manifest.jsonl") if l.strip()]
    done = {r[0] for r in con.execute("SELECT key FROM pushed")}
    tally = {"in_vault": 0, "pushed_now": 0, "pending": 0, "rejected": 0, "conflict": 0, "file_sha_mismatch": 0, "missing_file": 0}; n = 0
    for m in rows:
        rel = m["path"]; parts = rel.split("/")  # <room>/<ist date>/<name>.webm
        key = "tapes/" + "/".join(parts[:3])
        if key in done: tally["in_vault"] += 1; continue
        if a.status: tally["pending"] += 1; continue
        if a.limit and n >= a.limit: break
        f = ROOT / rel
        if not f.exists(): tally["missing_file"] += 1; continue
        d = sha(f)
        if d != m["sha256"]: tally["file_sha_mismatch"] += 1; print("FILE SHA != MANIFEST:", rel, file=sys.stderr); continue
        code, body = put(key, f, d); n += 1
        if code in (200, 201):
            con.execute("INSERT OR REPLACE INTO pushed VALUES(?,?,?,?,?)", (key, d, f.stat().st_size, code, time.strftime("%FT%T%z"))); con.execute("DELETE FROM problems WHERE key=?", (key,)); tally["pushed_now"] += 1
        elif code == 409:
            tally["conflict"] += 1; con.execute("INSERT OR REPLACE INTO problems VALUES(?,?,?,?)", (key, code, body, time.strftime("%FT%T%z"))); print("CONFLICT (vault holds different bytes):", key, file=sys.stderr)
        elif code in (400, 413, 415, 422):
            tally["rejected"] += 1; con.execute("INSERT OR REPLACE INTO problems VALUES(?,?,?,?)", (key, code, body, time.strftime("%FT%T%z"))); print("rejected", code, key, body[:150], file=sys.stderr)
        else:
            tally["pending"] += 1; print("pending", code, key, body[:100], file=sys.stderr)
        con.commit()
    con.commit(); print(json.dumps({"manifest_rows": len(rows), **tally, "ledger": con.execute("SELECT COUNT(*) FROM pushed").fetchone()[0]}))
    return 0 if not any(tally[k] for k in ("pending", "rejected", "conflict", "file_sha_mismatch", "missing_file")) else 1
if __name__ == "__main__": sys.exit(main())
