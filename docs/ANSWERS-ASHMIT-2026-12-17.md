# Answers to Ashmit's questions, 17 Dec 2026

## 1. Box configs (systemd units, /etc/ot-vision, /etc/ot-guard on ORB2, ORB3, Pi)

Still offline on the tailnet today: vinay-orb2 (last seen 8 Dec), orbox3 (5 Dec), pi (16 Nov). Nothing more can be read until they are powered on.

What the repo already has: the unit templates as deployed from git (`edge/*/deploy/*.service`, `*.timer`, `edge/ot3-guard/apps/room-recorder-linux/deploy/room-recorder@.service`, `room-bench@.service`). What is missing is only the installed copies and the `EnvironmentFile`s they read:

| unit | reads |
|---|---|
| `ot-cam@.service` | `/etc/ot-vision/%i.env` |
| `ot-view.service` | `/etc/ot-vision/view.env` |
| `ot-relay-serve.service`, `ot-relay-pull@.service` | `/etc/ot-vision/relay.env`, `/etc/ot-vision/relay-pull.env` |
| `ot-guard.service` | `/etc/ot-guard/notify.env` |
| `room-recorder.service`, `room-recorder@.service` | `/etc/room-recorder/room-recorder.env`, `/etc/room-recorder/%i.env` (`ROOM_RECORDER_DEVICE_UID`) |
| `ot3-health.service` | `/etc/ot3-link/health.env` |

When the boxes are back on, these get copied into `edge/<branch>/installed/` with secret values (ntfy topics, tokens) replaced by placeholders. The real values go to Ashmit privately, not into this public repo.

## 2. Surgery-to-text code

There is no production surgery-to-text pipeline yet, only lab pieces. They are now all in this repo; see `video/README.md`:

- film narrator (Qwen3-VL on Bedrock): `demo/or-box-demo-preview/scripts/build-captions.mjs`
- Drive film survey and record-completeness check: `video/drive-survey/scripts/`
- PeskaVLP scorer (ruled out as a claim guard, non-commercial licence): `video/surgvlp-lab/`
- room audio to text: `pipeline/` (gate, Sarvam drain, 6-mic STT)
- surgeon's spoken note to OT note: `demo/or-box-demo-preview/src/lib/note-agent/`

Not found anywhere reachable: `tools/ot-case-pack` and `tools/ot-case-sense` (the five-pass case builder from room audio, run on t4 in early November). They are in no git branch, not on t4 and not in the t4 archives. Their outputs survive on t4 under `~/eta-data/ot3-casepack/` and `~/eta-data/ot3-sense/`.

## 4. t4 and NinjaOne

t4 is V's own E2E Networks cloud machine (`eta-lab-t4`, 12 cores, 45 GB RAM, Ubuntu). It is not under NinjaOne. Disk: 813 GB, 90 % used, 86 GB free.

A small read-only uploader is technically fine: run it as its own Unix user with read access only to the folders it needs under `/home/eta/eta-data/`, as a systemd service. Those folders hold identified patient audio, video and vitals. **V approved the uploader on 17 Dec 2026.** Before installing, tell V which folders it reads and where the data lands.

## 5. Can t4 reach *.googleapis.com over HTTPS?

Yes. Direct, no proxy. Tested 17 Dec from t4: `storage`, `www`, `oauth2`, `firestore`, `pubsub` and `speech.googleapis.com` all answered in 0.06 to 0.56 s.

## 6. Pointing the room recorders at a different server

Not by configuration. The server origin is fixed at enrolment, must be `https`, and its host must be in a compile-time allowlist: `RoomEnrolment.allowedHosts = ["www.evenscribe.app", "evenscribe.app"]` (`edge/ot3-guard/apps/room-recorder-linux/Sources/BenchCore/RoomEnrolment.swift`). There is no environment or config override. Two ways to do it:

1. Add your host to `allowedHosts`, rebuild, deploy, and re-enrol each room with a token your server issues.
2. Serve the same API under `evenscribe.app` and route it to your server.

A third option needs no recorder change: each box keeps the full local tape (`tape.pcm`, 16 kHz mono), and t4 already pulls tapes on cron (`t4/bin/tape_pull.py`). You could take audio from t4 or the boxes instead of from the upload stream.

What your server has to answer (client code: `Sources/BenchCore/BenchClient.swift`; spec: `spec/U3-SERVER-SIDE.md`):

| step | request | answer |
|---|---|---|
| Enrol | `POST /api/room-recorder/enrol` `{token}` (no cookie) | `{install_id, room_slug, room_name, session: {token, expires_at}}`; errors as `{error: {code, message}}` |
| Auth | every later API call sends `Cookie: eta_room_session=<session.token>` | no refresh call exists; a refused token is logged |
| Poll | `GET /api/bench/commands?tab_id&prev_poll_at&recording_session_id&paused&mic_peak&mic_avg` plus install fields (`install_id, app_version, build_sha, hostname, os_version, hardware_model, disk_free_bytes, input_device_name, mic_state, session_open, tape_advancing, zero_ratio, update_channel, launched_by, never_sleep`) | `{ok, room_id, superseded, now, commands: [{id, kind, args, created_at}], assigned_channel}`. Kinds: `start_day, pause_day, resume_day, end_day, set_audio_input, check_update_now, report_diag, restart_engine` |
| Ack | `POST /api/bench/commands/<id>/ack` `{ok, session_id?, error?, ...}` | `{ok, id, status}` |
| Session | `GET /api/bench/sessions/active?tab_id&since`; `POST /api/bench/sessions` `{label, mic_label}`; `PATCH /api/bench/sessions/<id>` `{action: pause\|resume\|end, notes?}` | active: `{ok, resumable, session, next_idx: {primary, backup}, reason, handover_pending, tab_gone}`; create: `{session}`; patch: `{ok}` |
| Piece 1 | `POST /api/bench/upload-url` `{session_id, idx, content_type}` | `{already_verified, url, head_url, key, expires_in_seconds, method, content_type}` (presigned PUT and HEAD) |
| Piece 2 to 4 | HEAD `head_url`; PUT bytes to `url` (no cookie); HEAD again, size must match | storage answers |
| Piece 5 | `POST /api/bench/chunks` `{session_id, idx, content_type, started_at, ended_at, duration_ms, size_bytes, gap_before_ms, peak_level?, avg_level?}` | `{ok, key, upload_state, ended_disagrees?}` |

Pieces are `audio/webm`, Opus 32 kb/s VBR, 16 kHz mono, 20 ms frames.
