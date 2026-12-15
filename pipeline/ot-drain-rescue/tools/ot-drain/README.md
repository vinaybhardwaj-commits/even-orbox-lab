# ot-drain

Dry-run gated OT drain (OT-DRAIN W14 hook). Two cron steps over the tape manifest and the `ot-speech-gate` module:

1. `ot_gate.py` gates each undecided OT chunk with Silero and appends a GateResult line to `gate-decisions.jsonl`.
2. `ot_send.py` packs the passing chunks into Sarvam-sized blocks and, in dry mode, writes one line per would-be request to `dry-send.jsonl`.

**Dry mode (default) cannot send audio:** the sender never opens an audio file. `OT_GATE_DRY=0` is the live path (see "Live send" below).
Neither step deletes anything or writes under the tape dir other than `OT_GATE_DIR`.

Run with a Python that has the `ot-speech-gate` requirements (onnxruntime, numpy, silero-vad `--no-deps`; ffmpeg on PATH). The gate
is called as `python -m speech_gate <chunk.webm> --threshold T` from `../ot-speech-gate`, one process per chunk (so one bad file cannot sink
the rest; `--batch` exits non-zero for the whole list).

## Env vars

| var | default | meaning |
|---|---|---|
| `OT_GATE_ROOMS` | `room_mah3aspr` | comma list of manifest `room_id`s to gate (ORB2) |
| `OT_GATE_THRESHOLD` | `0.5` | Silero `--threshold` |
| `OT_GATE_DIR` | `~/eta-data/tapes/ot-gate` | decision/sender files; dir 0700, files 0600 |
| `OT_GATE_TAPES` | `~/eta-data/tapes` | tape root (manifest `path` is relative to it) |
| `OT_GATE_MANIFEST` | `$OT_GATE_TAPES/manifest.jsonl` | manifest |
| `OT_GATE_PKG` | `../ot-speech-gate` | gate module dir |
| `OT_GATE_MODE` | `send_segments` | `send_segments` or `send_all`. Gate writes it as the decision for passing chunks; sender: `send_all` here always wins |
| `OT_GATE_DRY` | `1` | `0` = live send to Sarvam (see "Live send") |
| `OT_GATE_STT_MODE` | `codemix` | Sarvam STT mode for live blocks (model is fixed `saaras:v4`) |
| `OT_GATE_LEDGER_DIR` | `~/eta-data/sarvam-ledger/ot-drain` | one ledger line per block, `<day_ist>.jsonl` |
| `SARVAM_SA_KEY_FILE` | `~/.secrets/sarvam-sa.json` | service-account key for the Even AWS gateway (read from disk, never printed) |
| `OT_GATE_FORCE_SEND_ALL` | `0` | `1` = kill switch: gate turns `skip` into `send_all` (`forced:true`), sender sends the whole chunk even for skip rows |
| `OT_GATE_DAILY_INR_CAP` | `50` | INR per IST day; the sender stops before the chunk that would exceed it |
| `OT_GATE_SINCE` | unset | ISO datetime (no offset = IST). Rows with `started_at` earlier are **backlog**. Unset: the first run writes `OT_GATE_DIR/since.txt` = that run's IST midnight and every later run reuses it, so an install never gates history by accident. Set: overrides and rewrites `since.txt` |
| `OT_GATE_BACKLOG` | `0` | `1` = also gate and pack backlog rows, after all live rows of the run |
| `OT_GATE_RESCUE_THRESHOLD` | `0.2` | rescue pass: a chunk the main threshold would **skip** gets a second segmentation at this threshold from the SAME Silero probabilities (one model pass). Any speech there -> `send_rescue`, rule `rescue@0.2`. `0` = off |
| `OT_GATE_BACKLOG_DAILY_INR_CAP` | `10` | INR per IST day for backlog rows only; counted separately from `OT_GATE_DAILY_INR_CAP` |

CLI: `python ot_gate.py [--limit N] [--dry-run] [--rescue-backfill-since ISO]` (`--dry-run` is a no-op marker; the gate step only reads audio and appends decisions), `python ot_send.py [--limit N]`.

## Rescue pass

Measured (silero-check, OT2): at 0.5 the gate skips chunks holding real speech in >= 15% of working-hour skips; re-checking only skipped chunks at 0.2 catches 9/9 for ~INR 0.89/day, while lowering the global threshold costs ~INR 11/day.

- Gate: a chunk with `speech_s == 0` at the main threshold is cut again at `OT_GATE_RESCUE_THRESHOLD` using the probabilities already computed. Rescued rows: `decision:"send_rescue"`, `rule:"rescue@0.2"`, `segments` = the rescue spans; every checked skip also records `rescue_threshold`, `main_speech_s`, `rescue_speech_s`.
- Sender: `send_rescue` is packed and sent exactly like `send_segments`, under the same daily caps. `sent.jsonl` / `dry-send.jsonl` rows and every ledger row carry `variant:"rescue"` (ledger rows of normal sends carry `variant:"main"`), so rescue spend is separable.
- Sender reads the LAST line per chunk when an earlier line is a skip, so a backfill line supersedes the original skip.
- Backfill (one-off): `python ot_gate.py --rescue-backfill-since 2026-10-31T00:00:00+05:30` re-evaluates chunks whose latest decision is a skip with `started_at >=` that time, appends one line per chunk (`backfill:true`), never touches passed, forced or errored chunks, and skips any chunk already carrying `rescue_threshold`, so reruns do nothing. Rescued chunks are then sent by the normal sender run, subject to the since filter and caps.

## Cron (not installed by this PR)

```
15 * * * * umask 077; cd /path/to/tools/ot-drain && /path/to/venv/bin/python ot_gate.py  >> $HOME/eta-data/tapes/ot-gate/gate.log 2>&1
20 * * * * umask 077; cd /path/to/tools/ot-drain && /path/to/venv/bin/python ot_send.py  >> $HOME/eta-data/tapes/ot-gate/send.log 2>&1
```

Both are idempotent (a chunk id already in the log is never redone) and take a flock, so an overlapping run exits at once.

## Rules

- Gate: `skip` iff `speech_s == 0` at the threshold. Any gate error (undecodable file, missing file, sha mismatch, timeout) -> `send_all`, `error` set, `raw_s` from the manifest `duration_ms`.
- Packing (W14-HOOK): merge speech spans whose gap is < 1 s; pad each span 0.3 s both sides (clamped to the chunk); concatenate into blocks <= 28.5 s. A span that fits in a block is never cut (a new block starts instead); a span > 28.5 s is split. `send_all` = the whole chunk as consecutive 28.5 s blocks, no pad.
- Cost: `est_inr = block_s / 60 * 0.49`.
- Cap: cumulative est INR per IST day, live and backlog separately (summed from `dry-send.jsonl`); a chunk is sent whole or not at all. On the stop one `daily_cap_stop` event is logged once per day, nothing more is sent that day, the rest resume after 00:00 IST.

## Since filter and backlog policy

- Live = `started_at >= since`; backlog = earlier. A row with a missing or unparsable `started_at` counts as live. Backlog is never gated or sent unless `OT_GATE_BACKLOG=1`, and nothing is deleted: backlog rows stay in the manifest and can be drained later.
- **Order (gate and sender, changed from oldest-first):** live rows newest first, so a day's latest OT audio goes first; then, in backlog mode only, backlog rows oldest first. `--limit` applies to that combined order.
- Caps are separate. Live spend is capped by `OT_GATE_DAILY_INR_CAP`, backlog spend by `OT_GATE_BACKLOG_DAILY_INR_CAP`, each summed per IST day from `dry-send.jsonl` by the `backlog` field (missing = live). Backlog spend never reduces the live cap.
- If the live cap stops a run, the backlog is not started in that run (live is unfinished). A backlog cap stop logs its own `daily_cap_stop` (`backlog:true`), once per day.
- The sender decides live/backlog from `started_at` and the current since, so older decision lines without a `backlog` field are classified correctly.
- fable's wrapper `~/oc/ot-drain-since.py` (manifest-since.jsonl + `OT_GATE_MANIFEST`) becomes redundant once this is installed: point `OT_GATE_MANIFEST` back at the real manifest, set `OT_GATE_SINCE=2026-10-30T00:00:00+05:30` (or drop a matching `since.txt` into `OT_GATE_DIR`) and remove the wrapper.

## File formats (all JSONL, compact, no audio, no text)

`gate-decisions.jsonl`, one line per chunk:
`chunk_id, gate_version, room_id, started_at, rule("any_speech"), threshold, backlog(bool), decision(skip|send_all|send_segments|send_rescue), segments([[s,e],...] chunk seconds; [] for skip), raw_s, speech_s(null on error), n_segments, model_sha256(null on error), error(null|string), ts_utc` (+ `forced:true` when the kill switch changed a skip).

`dry-send.jsonl`, one line per would-be request:
`chunk_id, block_idx, n_blocks, block_s, offsets([[block_start, block_end, chunk_start],...]), est_inr, mode, forced, dry:true, backlog, ts_utc, day_ist`.
Offset map: audio at block position p in [block_start, block_end) is chunk time `chunk_start + (p - block_start)`.

`sender-events.jsonl`: `{"event":"daily_cap_stop","ts_utc","day_ist","backlog","cum_inr","next_chunk_id","next_chunk_inr","cap_inr"}`.

## Live send (OT_GATE_DRY=0)

- Each block is cut from the chunk audio per its offsets map (ffmpeg, 16 kHz mono s16, parts concatenated in block order) into ONE tmp file `OT_GATE_DIR/tmp/block.wav` (dir 0700, overwritten per block), then POSTed to the gateway's synchronous `/speech-to-text` (`saaras:v4`, mode `codemix`; `ot_sarvam.py`, same auth as eta-lab `kit/reb/sarvam_lane.py`).
- Up to 3 attempts per block with 2 s / 4 s backoff on 429, 5xx, timeouts and connection errors; any other 4xx is recorded, not retried.
- A chunk is done only when every block is ok. A chunk with a failed block is retried on the next run (only its missing blocks; a block whose raw response is not on disk is also redone). After 3 failed runs (distinct `ts_utc` with a not-ok line) one `send_failed` event is logged and the chunk is not retried.
- `sent.jsonl` (0600), one line per block, no text: `chunk_id, block_idx, n_blocks, block_s, offsets, est_inr, mode, forced, backlog, request_id, stt_model, stt_mode, http_status, attempts, ok, error, ts_utc, day_ist`.
- `OT_GATE_DIR/transcripts/<day_ist>/<chunk_id>.json` (0600; written after every ok block, `complete:true` when all are in): raw Sarvam response per block, plus `stitched` = `[{t0_s, t1_s, text, lang}]` in CHUNK time. The sync route returned no timestamps (measured 3 Nov), so each block maps to one entry from the chunk time of its block start to that of its block end; a block that joins several speech spans therefore covers the gaps between them. If a response carries word timestamps, words are grouped per offset part and each group is mapped.
- Caps: live and backlog separately, summed from `sent.jsonl` ok lines of the IST day plus the chunk about to be sent (only its not-yet-ok blocks); sent whole or not at all; same `daily_cap_stop` event. Failed attempts count as zero.
- One ledger line per block in `OT_GATE_LEDGER_DIR/<day_ist>.jsonl` (`sarvam.ledger.job.v1`, `caller:"ot-drain"`, `ref:"ot-drain:<chunk_id>:<idx>"`).
- After a `daily_cap_stop`, nothing more is sent that day for that class (live or backlog), even a smaller chunk that would fit.
- A 2xx with an unparsable body is not retried in the same run (it is billed); recorded `bad_body`.
- Each attempt writes a `phase:"start"` ledger line (est 0) before the call; a start with no finish line marks a possibly-billed lost call.
- Kill switch `OT_GATE_FORCE_SEND_ALL=1` and the flock work as in dry mode.

## Tests

```
python -m pytest -q                    # synthetic fixtures, no audio
OT_DRAIN_IT=1 python -m pytest -q      # adds the real-gate test on 2 real ORB2 chunks (needs tapes + gate venv, ~7 s)
```

## Go-live checklist (OT_GATE_DRY=0)

1. Gate has run on the full ORB2 backlog in dry mode; review skip rate and `dry-send.jsonl` INR totals against W14-REPORT.md.
2. `live_send` is wired (branch `orb/ot-drain-live`; see "Live send"). Run it with a Python that has `requests` and `google-auth` (e.g. `~/.venv-sarvam`).
3. orb-orch gives an explicit GO, and `OT_GATE_DAILY_INR_CAP` is set to the approved figure (default 50).
4. Kill switch `OT_GATE_FORCE_SEND_ALL=1` tested; a wrongly skipped chunk can be found in `gate-decisions.jsonl` and re-sent (the gate never deletes the R2 object).
5. The cron python for live mode must be `~/.venv-sarvam` (verified 3 Nov: imports `requests` and `google-auth`; the real call ran with it), or install `requests` + `google-auth` into `~/venvs/ot-drain` (verified NOT present there: it has pytest only). Otherwise every live run crashes at start.
6. Cron lines installed on the one host that owns the drain, only after 1-4.
