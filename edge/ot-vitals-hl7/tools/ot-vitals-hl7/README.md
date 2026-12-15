# ot-vitals-hl7: OT3 monitor vitals feed

Mindray uMEC 120 (OT3) -> HL7 (IHE PCD-01 ORU^R01 numerics every 10 s + waveforms every 1 s, PCD-04 ORU^R40 alarms) -> listener on orbox3 or pi -> t4 -> per-case view.

| step | tool | where it runs |
|---|---|---|
| log raw HL7 | `listener/` (see `listener/README.md`, `deploy.sh`) | orbox3, pi |
| copy raw to t4 | `vitals_pull.py` | t4, hourly cron |
| parse a day | `vitals_parse.py --day D` | t4 |
| patient-connected + case state | `patient.jsonl` (parse), `case_state.py --day D` | t4 |
| case view next to the transcript | `vitals_case.py --day D --t0 HH:MM --t1 HH:MM [--case-dir ...]` | t4 |

## Cron (t4, hourly; V installs)
`7 * * * * cd /home/eta/dev/Even-Transcription-Assistant/tools/ot-vitals-hl7 && python3 -B vitals_pull.py >> ~/eta-data/ot3-vitals/raw/pull.log 2>&1`
Pull copies **every** source file whose t4 copy is missing or not yet verified, whatever its age (`--days N` limits it), to `~/eta-data/ot3-vitals/raw/<host>/<day>/raw-<HH>.log`
with `rsync --partial --rsync-path="sudo -n rsync"`, retried (the wifi link stalls). Closed hours (IST hour has passed) are verified size + sha256 against the source and then **gzipped on t4**
(`raw-<HH>.log.gz`; `raw/manifest.json` keeps the sha256 of the UNcompressed bytes; `vitals_parse.py` reads both). Exit code 1 on error or mismatch. There is no retention on t4 (nothing there is ever deleted).
`vitals_pull.py --trim` is a dry run: it lists raw files on the HOSTS older than 3 days (pi) / 14 days (orbox3) whose t4 copy (uncompressed) matches the source sha256, and never from a directory that is today's or
yesterday's by the real date. `--trim --yes` deletes them, only if size+mtime on the host are unchanged between the sha and the `rm` (checked in the same remote command), and logs each to `raw/trim.log`.
Nothing here has been run against the hosts yet; it is unit-tested with a fake ssh/rsync runner.

## Backup
`~/eta-data` is already in the nightly R2 restic backup, so everything under `~/eta-data/ot3-vitals/` (raw copies and parsed days) is backed up with no extra job. Nothing leaves t4 otherwise.

## Outputs of `vitals_parse.py --day D` (in `~/eta-data/ot3-vitals/<D>/`, raw is never modified, reruns overwrite)
`numerics.jsonl` (t_recv, t_recv_ist, t_mon raw, host, conn, MDC code and name, value, unit, obx_sub_id, valid, proto), `alarms.jsonl` (one row per message), `alarm_pairs.jsonl` (start/end with duration;
unpaired starts stay `open`; a second start while open is `repeats`), `waveforms/<channel>-<HH>.npz` (int16 samples, block_len, invalid mask, block_t_recv, block_t_mon, samp_rate, resolution, inop; ECG 500 Hz, PLETH 60 Hz, CO2 40 Hz;
32767 = invalid), `events.jsonl` (CONNECT/CLOSE/ERR/LISTEN, truncated messages, gaps > 15 s), `patient.jsonl`, `day.json`, `RESULT.md`. `pid.admin.jsonl` appears only if a message carried demographics.
- **Time base is our receipt epoch.** The monitor labels its local IST clock as +0000, so MSH-7 is read as IST wall time and kept as a second field; `day.json` has median/p95/min/max of (monitor - receipt) **per monitor boot** (a boot = after a data gap > 60 s with a CONNECT on a host whose own listener did not restart in the gap; a listener restart is not a boot) and per host inside it. On 10 Nov that is -8.14 s before the 13:42-13:48 power-off and -8.22 s after, on both hosts alike (the monitor stamp is ~8 s *earlier* than receipt; buffering or clock error is not known). No orbox3-vs-pi clock offset is derived from it.
- Both protocol versions parse: 1.0 (MSH-7 like `20261110130620000+0000`, resolution code 2327) and 1.2 (`20261110135606.0000+0000`, code 67917, extra pleth resp rate). Unknown MDC codes are kept as numeric rows.
- De-dup across hosts key: (MSH-10, MSH-7, message type, sha1 of body). A connection id cannot be in the key (the same message seen on the other host has another one).
- Connection ids: the listener writes `conn=<start-epoch>-<pid>-<n>` (unique across restarts and across processes; v3 `<start-epoch>-<n>` still parses). Older logs have none, so a session = CONNECTs within 2 s of each other (reset at LISTEN), plus `/data` or `/alarm` by message type. That is an inference. `PARTIAL <bytes>` records (an unfinished frame at disconnect/SIGTERM) are counted and never parsed as messages; `clock_unsynced` records are counted in `day.json`.
- **Alarms** (`alarms.jsonl`, `alarm_pairs.jsonl`): an `end` carries OBR-29, a parent reference to the start's OBR-3 filler id (present in 1.0 too, e.g. 10 Nov 13:55:18). Pairing, per monitor boot and across hosts:
  1. an end WITH a parent reference closes only the open start whose filler ids include it (most recent such start; filler ids restart at 1 on a reconnect); if none matches it is an `orphan_end` and closes nothing;
  2. an end without one closes the most recent open start with the same protocol-independent `alarm_key` (the MDC name: LEAD_OFF is code 196680 in 1.0 and 196880 in 1.2; both raw codes are kept);
  3. a second start of the same key while open is a refresh (`repeats`); its filler id joins the pair.
  A start never ended is closed at the next data gap > 60 s (`closed_reason` `monitor_off` if the monitor reconnected after it, else `link_lost`) or at the end of the day's data (`end_of_data`, `open_at_end_of_data`); it is never carried into another day or boot (`open` stays true: it had no real end).
  **Onset vs re-announcement:** a start within 3 s after a CONNECT on that host is `start_at_connect`: the monitor resends alarms that are already active when a connection comes up, so it is a re-announcement and the true onset is unknown (durations are lower bounds). `RESULT.md` and `vitals.admin.md` list the two separately.

## Patient-connected intervals (`patient.jsonl`)
Constants are in the `PATIENT_CFG` block in `vitals_parse.py` and the plausibility ranges in `vitals_core.PLAUSIBLE` (one shared `valid_value()` also decides `valid` in `numerics.jsonl`; it rejects 32767, 8388607 and the other sentinels).
Time is cut into 10 s slots per monitor boot (centred on the boot's report phase, so receipt jitter cannot leave a hole). A slot is valid when it holds a **fresh** (OBX-14 corrected by the per-boot offset within 30 s of receipt; a resent
NIBP with its old stamp is stale) **valid anchor** parameter: SpO2 50-100, ECG HR 20-300, etCO2 >= 5 mmHg or NIBP systolic 40-300. PR (20-300) and RR (4-80) are listed as live but never make a slot valid alone. Connected when >= 4 of the last 6 slots are valid
(a missing slot is empty); start = first valid slot in that window; ends after 12 consecutive empty slots (reason `no_valid_120s`, `link_or_monitor_off` or `end_of_data`). Each interval lists the live parameters and any Standby/sensor-off type alarms within 60 s of an edge.
What an interval means: an anchor parameter at least every 120 s (4 of the last 6 ten-second slots hold a fresh valid value; one NIBP measurement resent with its own OBX-14 fills 4 slots and can open an interval alone; NIBP every 5 min can bridge SpO2 dropouts of a few minutes). It is not continuous monitoring.
Known limits: after an interval is open, a trickle of one valid report every 115 s (11 empty slots) keeps it open (12 empty slots end it; ruled that way); readings before the 4-of-6 threshold is reached are not back-filled (10 Nov: 3 valid slots at 13:03:21-41 fall before the listener-restart gap and are reported as `valid_slots_outside_intervals`).

## Case state (`case_state.py --day D`)
Per IST minute: `vitals_connected` (a patient interval covers >= 30 s of it), majority camera label per role from `~/eta-data/ot3-frames/<role>/<D>/index.jsonl`, `table_occupied`, and
`state` = CASE (both) / VITALS_ONLY / TABLE_ONLY / IDLE. `table_occupied` is a pluggable input: `--table-minutes file.jsonl` or `--table-detector module:func`, else the head-down label rule **only if** a non-"ceiling" label exists.
On 10 Nov every `head-down` frame is labelled `ceiling` (10281 rows), `head-diag` has no labels (all `None`), `side` has 40 rows (restarted 14:13), so occupancy is reported **unsupported**:
states are VITALS_ONLY / IDLE only and no CASE is emitted. The table detector is a separate lane. CASE intervals merge gaps < 10 min and start at the first minute both are true. Run `case_state.py` after `vitals_parse.py` (a re-parse rewrites RESULT.md without that section).
**Camera note:** all three cameras were re-aimed on 10 Nov at about 14:20 IST and the side frames restarted at 14:13, so labels or detectors from before then do not transfer to after.

## Case view (`vitals_case.py`)
`vitals.admin.md` + `vitals.json`: per-minute median SpO2, PR, RR (pleth/airway resp), PI, minimum SpO2, any other numerics present (extra columns), alarm starts/ends by name; with a case dir
(`~/eta-data/ot3-case/<D>/transcript.admin.md`, else `part[0-9]*/`) the transcript lines are interleaved under their minute. Roof time base is orbox3. Pi rows use `--pi-offset-s` (default 0, both hosts are NTP-synced);
the file states the median (monitor - receipt) per monitor boot, for information only. Alarm columns separate onsets from re-announcements.

## Tests
`python3 -B -m pytest -q -p no:cacheprovider tests` (no network; a loopback listener test binds 127.0.0.1). Fixtures in `tests/fixtures/raw` are cut from the real 10 Nov logs by `tests/make_fixtures.py`, which blanks every PID and PV1 identity field first (a test fails on any non-empty PID name or id); the truncated
message is a real message cut at 55%, and one pi record is a copy of an orbox3 message with a later receipt stamp for the de-dup test). No real log held a truncated message.
