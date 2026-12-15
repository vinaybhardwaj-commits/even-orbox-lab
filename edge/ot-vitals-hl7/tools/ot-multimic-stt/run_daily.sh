#!/bin/bash
# ot-multimic-stt daily runner (Part B). Usage: run_daily.sh [IST-date]   (default: today IST)
# 1) cut the 5 labcap mics for every OT3 speech block of the day (aligned to the roof; numpy python)
# 2) Sarvam saaras:v4 codemix via the ot-drain client, OWN ledger + INR 50/day cap (sarvam venv)
# 3) t4 router twin 127.0.0.1:8083 (any hour; the Mini 21:30 rule no longer applies)
# 4) scorecard for the day. Idempotent: every step skips what is already done.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${MM_OUT:-$HOME/eta-data/ot3-6mic}"
DAY="${1:-$(TZ=Asia/Kolkata date +%F)}"
NP="${MM_PY_NUMPY:-python3}"
SV="${MM_PY_SARVAM:-$HOME/.venv-sarvam/bin/python}"
CAP="${MM_DAILY_INR_CAP:-50}"
umask 077
mkdir -p "$OUT/$DAY" "$OUT/ledger"
cd "$HERE" || exit 1
echo "== $(date -u +%FT%TZ) ot-multimic-stt $DAY"
$NP mm.py cut --root "$OUT/$DAY" --day "$DAY"
$SV mm.py send --root "$OUT/$DAY" --ledger "$OUT/ledger" --engine sarvam --day "$DAY" --cap "$CAP"
$SV mm.py send --root "$OUT/$DAY" --ledger "$OUT/ledger" --engine mini --day "$DAY"
$NP scorecard.py --day "$DAY"
