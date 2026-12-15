# ot-guard — OT3 mount watchdog

Detects within minutes that a webcam in OT3 has moved, sagged or fallen, or that the roof TONOR mic has fallen from the
ceiling, and pushes an alert to a phone via ntfy. One process per host (orbox3: camera `side` + roof mic; pi: cameras
`head-down`, `head-diag`). Lives only in `tools/ot-guard/`.

## Hard rules (also asserted in tests)
- No frame is ever written or sent. Frames are grabbed, reduced to ORB keypoints/numbers in memory, dropped. The stored
  reference (`/var/lib/ot-guard/baseline/<role>.npz`) holds keypoint positions (N,2), descriptors (N,32) and scalar
  stats — no pixels, edge map or thumbnail. `tests/test_main.py::test_no_image_ever_written` runs a full cycle and
  fails on any image file, image magic bytes, image-shaped array, or call to `cv2.imwrite/imencode`.
- No audio is written. The roof tape tail (last 60 s) is read into memory, reduced to dB numbers, dropped.
- Alert text = host, role, state, numbers, IST time only (allow-list in `notify.format_alert`).
- Cameras are opened, grabbed, released each sample (not held). Open failure = BUSY; 10 in a row = one "unavailable".

## Install (orchestrator, on the host)
    scripts/install.sh --dry-run     # shows every step; hosts other than orbox3 / the Pi are refused
    scripts/install.sh               # code -> /usr/local/lib/ot-guard, config -> /etc/ot-guard/config.json,
                                     # unit, random ntfy topic (prints only "topic created"), enable --now
    cd /usr/local/lib/ot-guard && <python> -m ot_guard.main baseline all   # ~3 min per camera, room in normal state
orbox3 uses venv `/opt/ot-guard/venv` (opencv-python-headless, numpy); the pi uses system python3 (cv2 4.6, numpy).
Read the topic yourself from `/etc/ot-guard/notify.env` (root 0600). Subscribe the phone to it in the ntfy app.

## Commands (`python -m ot_guard.main [--config F] ...`)
`run` | `baseline <role|all>` | `rebase <role>` (after a deliberate re-aim; logs a REBASE event, resets that tracker).
baseline/rebase only drop a request file in `/var/lib/ot-guard/requests/` and print "queued"; the running service applies it at the
start of its next cycle (camera: it grabs one baseline frame per cycle for 12 cycles, never sleeping inside a cycle; that camera
is not sampled meanwhile, the other roles and the mic are).
`--direct` does it in the CLI process, only for a stopped service.
| `status` | `selftest <role>` (live frame + synthetic shift/rotate/occlude/dim/black, printed, nothing saved)
| `notify-test`. `baseline roof-mic` / `rebase roof-mic` reset the mic numbers; they rebuild over the next 30 samples.

## Camera logic (every 60 s)
ORB (800 features) on a 640x360 gray frame (warm-up >= 40 frames and 1.5 s discarded; 2nd frame 0.5 s later, the one with
more keypoints wins). Reference = keypoints re-detected (within 3 px, descriptor match) in >= 75% of 12 baseline frames,
so people and moving things drop out; needs >= 150 stable points with >= 5 each in >= 6 of 16 grid cells, else the
baseline command fails loudly. Compare: BF-Hamming ratio 0.75 + RANSAC partial affine -> `matched`, `shift_px` (max corner
displacement), `rot_deg`, `scale`, `luma`. States: DARK (luma < max(25, 0.35 x reference luma); neutral, but see below) / OK / MOVED / DRIFT / LOST / PARTIAL
(matched 0.10-0.25, neutral). Alerts: MOVED x3, LOST x15, median shift of last 30 >= 6, missing x2, BUSY x10; recovery
after 3 OK; same alert at most once per 60 min while it persists.

## Roof mic (orbox3)
Presence of an audio interface under USB port 3-7 (missing x2). Tape tail -> 0.25 s windows: floor (p10), p90, peak, low/high
band ratio. Baseline = median of first 30 samples. IMPACT (peak >= -1 dBFS then floor change >= 8 dB) alerts at once;
LEVEL SHIFT (floor >= 8 dB and band ratio >= 6 dB off baseline for 10 samples, reference mic `Device_1` floor within 3 dB
or unavailable); tape not growing x3. Reference mic is recorded 5 s/min into memory with `arecord`; busy -> skipped.
Tape is read directly (service runs as root, sandboxed) with a `sudo -n tail/stat` fallback for manual runs.

## Files written (all numbers/states)
`/var/lib/ot-guard/{state.json,health.json,baseline/*.npz,events/<role>/<IST-day>.jsonl}`; events older than 14 days pruned.

## Tests
`/tmp/guardvenv/bin/python -m pytest -q tools/ot-guard/tests` (cv2 tests skip without cv2). No camera, no network.

## Dark views (fix2)
A DARK camera is neutral for the MOVED/LOST logic. Multi-camera host: if the previous sample was a lit OK view and every other
camera is still lit, 5 DARK samples in a row alert "view dark (lens covered or fallen face-down)" (high). All cameras dark together
= room lights, no alert. Single-camera host: alert after 12 h continuous DARK (default priority).
MOVED alerts at >= 3 MOVED among the last 6 non-OK samples (LOST/PARTIAL in between do not reset; OK resets).
Mic impact is judged over >= 30 s of tape after the impact (carried across cycles). A per-role exception is state ERROR (10 in a
row = one "guard check failing" alert) and never stops the other roles.

## fix3 notes
DARK also when luma < 0.6 x reference luma and fewer than 20% of the reference points match (night on a dark-baselined scene).
"view dark" fast path (5 samples) only for luma < 25 right after a lit OK view while other cameras are lit; any other dark view
while others are lit alerts after 15 as "view lost/dark". Missing baseline file = NOBASELINE (alert "no baseline" after 10); corrupt
file = ERROR (alert after 10). dark_long (single camera) is sent once per dark streak. Mic check runs first each cycle.

## Shared camera feed (live view)
`"source": "sock"` on a camera in `config.json` makes the guard read the newest JPEG from `/run/ot-vision/<role>.sock` (ot-cam, the single
owner of the camera) instead of opening the device each minute. Decode to gray 640x360 in memory, two frames 0.5 s apart as before.
- Port gone from sysfs -> MISSING (disconnected alert, unchanged). Newest frame older than 10 s, empty (no signal) or undecodable ->
  STALLED: neutral like BUSY (never a camera fault); 10 in a row -> one "camera feed stalled" alert (default priority), hourly repeat.
- Socket absent: BUSY while waiting; only after 5 minutes absent AND the device opens does it watch the device directly again.
- `"public_health": "/run/ot-vision/guard-health.json"` also writes the health dict (states + numbers, mode 0644) for ot-view and the Pi relay.
- Switching a camera to `sock` changes the pixels slightly (ffmpeg scale + JPEG q6 on ORB3): run `rebase <role>` once afterwards.
- Thresholds are unchanged.
