# ot3-intraop

Small web service for the anaesthetist in OT3: live vitals, a placeholder alarm forecast panel, and an
intervention log filled by touch. Precursor of the PACU view in the OR Box demo. Python 3.10 standard
library only, no login, no CDN. Tailnet only. Build and test only: nothing here is installed or started.

## Files
- `server.py` the service. `page.html` the page (inline CSS and JS). `vocabulary.json` groups, entries, fields, presets (served at `/api/vocab`, also the validation source).
- `tests/` unit tests (`test_intraop.py`, `test_oref_attacks.py`, `test_fix1.py`; node is used for the page's pure functions), `tests/fake_live.py` a fake live board, `tests/browser_check.js` a manual headless-Chromium check (playwright-core, see its header). Unit tests (`python3 -B -m unittest discover -s tests`). `ot3-intraop.service` systemd user unit, not installed.

## Configuration (environment)
| variable | default |
|---|---|
| INTRAOP_BIND / INTRAOP_PORT | 100.86.4.104 / 8492 |
| INTRAOP_DATA | /home/eta/eta-data/ot3-intraop (log in `<data>/log/<IST date>.jsonl`) |
| INTRAOP_LIVE_URL | http://100.86.4.104:8490/api/latest (read-only; 3 s timeout, cache 2 s) |
| INTRAOP_CASES | /home/eta/eta-data/ot3-table-watch/cases.jsonl (read-only) |

## API
- `GET /` page. `GET /api/vocab`. `GET /api/state` `{now, now_epoch, case, live{ok, age_s, monitor, vent, table, error}}`.
- `POST /api/event` JSON, max 4 KB. Fields `group, entry, offset_min (0,1,2,5,10), retry_age_s (0 to 900), voids` plus the group's fields. Unknown group, entry or field, wrong type, bad JSON: HTTP 400 with a plain reason. The server adds `id, ts_server, ts_event, case_patient_on, client`.
- `GET /api/events?case=<patient_on>|open|today` newest first by ts_event, each with `voided` and `voided_by`. Void events are in the list too (they carry `voids`); the page hides them. No `case`: the open case, else the last 12 hours. An unknown `case` value is 404 (it is only matched against cases.jsonl, never used as a path).
- `GET /api/totals?case=...` totals plus `case`.
- Any other method or path: 404 or 405. The server only appends; no edit, no delete.

## Rules worth knowing
- **Void.** A voiding event repeats the target's group and entry, carries `voids: <id>` and no other fields. The target must be in the last 2 IST days of log files. Voiding a void, voiding twice, or a group/entry mismatch is 400. Voided status is judged over all events read, so a void posted after the case closed still applies.
- **Case membership.** An event belongs to a case if `case_patient_on` equals it, or its `ts_event` lies between patient_on and table_empty (open case: no upper bound). Files from the case's first IST day to its last (or today) are read, so a case crossing midnight lists both days.
- **Fluid totals.** Per fluid kind (crystalloid, colloid) and name (case-insensitive, no name = ""): every `completed` entry counts; a `started` entry counts only if no `completed` entry of the same kind and name has a later `ts_event`. So start 500 then complete 500 counts 500 once; a start that never completes counts its volume; a second bag started after a completion counts again. Voiding the completion re-opens the start.
- **Other totals.** Blood products sum `units`. EBL and urine are the latest cumulative by ts_event. `vasopressor_boluses` counts vasopressor drug events with mode bolus or no mode. `last_position`, `technique` are the latest by ts_event. `lines` lists line events in order.
- **Live source.** Fetched in a background thread; `/api/state` never waits more than 1 s (first call only), `/` and `/api/event` never wait. Each value keeps its own epoch `t`; the page shows its age and greys anything over 60 s old, and shows "Monitor data not arriving" when nothing is fresh.
- **Presets** are one-touch shortcuts, not validated; any name can be typed. The lists in vocabulary.json (esp. antihypertensive, antibiotic, other, and the crystalloid/colloid split) were chosen by the builder and should be reviewed by an anaesthetist.
- **Failed save and idempotency key (oref patch).** The page keeps the entry on screen with a red bar. Each entry carries `key` (8 to 64 of `A-Z a-z 0-9 - _`), made in the page and kept for every retry of the same body; a changed body gets a new key. The server looks the key up in the last 2 IST days of log files and returns the first stored object for a repeated key, writing nothing. Writes hold a thread lock and an flock on `<data>/log.lock`.
- **Other oref rules.** A drug `dose` needs a `unit`. An event that names another case (`case_patient_on` set and different) never joins a case by time. Fluid names also match with spaces and underscores treated alike. Text refuses control characters, U+2028/2029, lone surrogates and bidi controls. A stalled client is dropped after 10 s.

## Run
`INTRAOP_BIND=127.0.0.1 INTRAOP_PORT=18492 INTRAOP_DATA=/tmp/x python3 -B server.py`

## Fix1 additions
- **One-touch entry.** `vocabulary.json` has a `quick` list per entry (each item a complete event) and a top-level `most_used` list (at most 8, shown as the Most used row, one touch). A quick item saves at once at time Now; Custom opens the full form. An entry with no required field saves on the entry touch (two touches in all); entries named in a group's `ask` list (spinal, epidural, regional block, IV and arterial/central line) open the form first so the block height or site can be typed. Every save shows the saved sentence and an Undo (a void) for 5 s. The server checks every quick and most_used item as a valid event when it starts and refuses to start on a bad file.
- **The preset doses are PLACEHOLDERS.** Every dose, unit, volume and the Most used choice in `vocabulary.json` was picked by the builder from the brief. Anaesthetists must review and edit them before clinical use.
- **Retry time.** A failed save is retried with the same `key`. The page sends `retry_age_s`, whole seconds since the first attempt of that entry on a monotonic timer (`performance.now`), never the page clock. The server stores it and sets `ts_event = ts_server - offset_min - retry_age_s`; values outside 0 to 900 are 400. The page caps at 900 (an entry retried after more than 15 min keeps the 15 min shift, check the time). A replay of a stored key returns the first stored event unchanged.
- **Limits.** `volume_ml` max 5000 per entry, `cumulative_ml` max 20000, `units` max 50, `dose` above 0. Any unknown HTTP method is 405. A cumulative loss lower than the previous total is accepted; `/api/totals` lists it in `loss_warnings` and the page shows "Blood loss total went down from 400 to 300" under the totals until the next loss entry of that kind.
- **Totals lines** list only `new_iv`, `arterial_line_in`, `central_line_in`, with site. **Vitals** are ordered Heart rate, SpO2, Blood pressure (cuff, mean in brackets, greyed after 15 min as on the live board), Arterial pressure, Resp rate, EtCO2, FiO2, Peak pressure, then others under their raw names; ventilator values take `polled.vent` as their time and grey after 60 s.
