# even-orbox-lab — OR Box (OT recorder) code

Handoff for Ashmit, 16 Dec 2026. This repo holds all code and docs for the **OR Box**: the capture system in Even Hospital's operating theatres. Private repo. No secrets, no patient data, no recordings. Tailnet IPs and hostnames are left in on purpose.

## What the OR Box is

It captures what happens in EHRC OT2 and OT3 and turns it into a case record:

- **Room mics** record the theatre (OT3 has a multi-mic array, OT2 has one recorder box).
- **Webcams** (head-down, head-diagnostic, side, roof) give frames and short clips. OT3 cameras run on the Pi.
- **uMEC 120 patient monitor**: vitals arrive over HL7. A monitor-screen OCR path exists for cases without HL7.
- **Mindray WATO EX-35 ventilator**: ventilator data arrives over HL7.
- **Uploads** go to EvenScribe/Scribe; tapes and captures are pulled to **t4** (the lab server) on cron.
- **t4** processes them: gating (Silero speech gate, drain to Sarvam STT), multi-mic STT, case reconstruction, live board, intra-op page, table watch, heartbeat alerts.
- The **surgeon step-check page** (surgeon2) lets surgeons review clips and answer questions.
- The **EMR demo** (or-box-demo, Next.js) shows how an OT case should appear in the EMR.

## Folder map

| folder | what it does | where it runs | how it is started |
|---|---|---|---|
| `edge/<branch>/` | Code that runs on ORB2, ORB3 and the Pi: room recorder (Linux build), `ot-guard` (alerts), `ot-vision` (cameras, live view), `ot-labcap` (multi-mic capture), `ot-frames`, `ot-audio-paths`, `ot-noise`, `ot-vitals-hl7`, `ot-monitor-ocr`, `ot-link`. One folder per ETA-repo branch, only files that branch adds or changes. Stacked branches share files: each folder has `MANIFEST.txt` saying where each file is stored. | ORB2, ORB3, Pi | systemd units on each box (not in this repo yet, see below) |
| `pipeline/main-tools/` | `tools/ot-drain` (gate + Sarvam sender), `tools/ot-speech-gate`, `tools/orbox-lab` from ETA `origin/main` | t4 | cron: `ot_gate.py` :15/:25, `ot_send.py` :20/:30 (see `t4/crontab-ot.txt`) |
| `pipeline/ot3-6mic-stt`, `ot3-micq`, `ot3-case-recon`, `ot-drain-rescue`, `ot-listen1`, `eta-lab-orbox-lab`, `tooling-import-r3`, `o20-fixes`, `o24-cutter-rate`, `ot-drain-silero` | Further pipeline branches: 6-mic STT, mic quality, case reconstruction, drain rescue, lab mirrors. Several are fully merged into main (0 changed files). | t4 | cron (6-mic daily, micq nightly) or manual |
| `t4/ot-heartbeat/` | Runs one check of OT2/OT3 systems every 3 min, sends ntfy alerts | t4 | `ot-heartbeat.timer` |
| `t4/ot3-intraop/` | Anaesthetist intra-op page (vitals, log, touch UI), port 8492, tailnet | t4 | `ot3-intraop.service` |
| `t4/ot3-live/` | OT3 live board: cameras, monitor, ventilator, port 8490, tailnet | t4 | `ot3-live.service` |
| `t4/ot-table-watch/` | OT3 table watch, alerts | t4 | `ot-table-watch.service` |
| `t4/srv-surgeon2/` | Surgeon step-check page, 43131 tailnet, 43132 password-gated public listener | t4 | `orbox-surgeon2.service` |
| `t4/bin/` | `ot3-gold-pull.sh` (5-min safety copy of OT3 events), `orb-trim-step.sh`, `orb-art.py`, R2 labcap scripts, `tape_pull.py`, `tape_vault_push.py` | t4 | cron |
| `t4/systemd/` | User units for the above plus `orbox-demo*.service` | t4 (`~/.config/systemd/user`) | `systemctl --user` |
| `t4/crontab-ot.txt` | The OT-related lines of t4's crontab | t4 | `crontab -e` |
| `t4/orb-orch/` | OrbOrch specs, orders, `code-f32` (monitor OCR), mindray research, `pull_case.sh`, `live_roof.py`. Code and specs only | t4 | manual |
| `t4/oc-misc/` | `orbox-share` (Cloudflare tunnel config), `orbox-o24`, `mb-ot` | t4 | manual |
| `demo/or-box-demo/` | EMR demo app (Next.js), branch `three-examples` at `d665a4d` | t4 (43127 live, 43126 frozen copy) | `orbox-demo.service`, `orbox-demo-stable.service` |
| `demo/or-box-demo-origin/` | V's original mockup, kept for reference | nowhere (Air copy) | `npm run dev` |
| `demo/or-box-demo-preview/` | EMR demo as on the preview: every screen, incl. knob path, knob mirror and status, tablet page, full-film playback with captions. Branch `demo/film-merge` at `ed85bf4` | t4 (43128) | `orbox-preview.service` |
| `demo/VERSIONS.md` | Map of every demo version: live, frozen copies, preview, unreleased branches. Full demo git history is in this repo as branches `or-box-demo/*` and tags `or-box-demo/*` | — | — |
| `demo/tooling/` | t4 check scripts (six-check, full-film, tablet page, surgeon, lap shot, probe) and the preview build script | t4 | manual |
| `knob/firmware/` | CrowPanel rotary knob firmware (ESP32, Arduino), version 1.1, branch `knob-late` at `0d558b7`. Full history as branches `knob-fw/*` | knob (built on the Yoga) | `tools/build.sh`, flash over USB |
| `knob/case/` | 3D-printed knob case scripts, measurements and renders | Yoga | manual |
| `video/` | Surgery-to-text lab code: Drive film survey, PeskaVLP scorer. See `video/README.md` | t4, Mini | manual |
| `docs/ANSWERS-ASHMIT-2026-12-17.md` | Answers on box configs, surgery-to-text code, t4 access and network, room recorder server protocol | — | — |
| `docs/prd/` | Product docs from the `even-or-box` repo: PRD, handover, vendor specs, context | — | — |
| `builder metasurfer orb2-cutter orb3-lab orb3-remote orders refuter` | Existing lab folders, untouched (see "Earlier notes" below) | ORB2, ORB3 | manual |

`SOURCES.md` lists the source path or repo+branch, commit and copy date for every folder.

## Machines

| name | host / tailnet | role |
|---|---|---|
| ORB2 | `vinay-orb2` | OT2 recorder. Must stay fully remote once placed |
| ORB3 | `orbox3` | OT3 recorder box and lab/dev box (multichannel recorder experiment) |
| Pi (ORB3Sat) | `pi` | Raspberry Pi 4, OT3 cameras, ot-guard, ot-frames, vitals HL7, labcap |
| t4 | `eta-lab-t4`, `eta@100.86.4.104` | Lab server: pulls, gating, STT, live board, surgeon page, demo |
| Mini | `mini`, `100.75.214.19` | Mac Mini: shared dev infra, `gh`, git pushes |
| Air | `vinays-macbook-air`, `100.102.39.15` | V's laptop: holds the original mockup |

## Not in this repo yet

ORB2, ORB3 and the Pi were powered off on 16 Dec 2026 and could not be read. Missing:

- systemd units on those boxes (`ot-cam@*`, `ot-frames`, `ot-guard`, `ot-vitals-hl7`, `ot-device-watch`, `ot-labcap@*`, recorder service)
- `/etc/ot-vision/*.env` (camera and vision config)
- `/etc/ot-guard/notify.env`
- the room-recorder config on ORB2 and ORB3
- the `~/wt/ot3-*` worktrees named in t4's crontab no longer exist; their code is on the `origin/orbox/*` branches and so in `edge/` and `pipeline/` here

Copy these from the boxes when they are next on, then scrub them.

Other gaps: images were dropped by the scrub (the demo's `public/media/simulated-roof-room.png`, `docs/prd` screenshots and Scialytics references, favicons). The `.bc/` folders (builder-chain reports) were dropped too. `yoga/orbox/room-recorder-aarch64` is an ancestor of ETA `main` and adds nothing; the recorder code is `edge/ot3-guard/apps/room-recorder-linux`.

## Where secrets live (names only; nothing is in this repo)

| secret | where it is set |
|---|---|
| ntfy topic URL (`NTFY_URL`) | `/etc/ot-guard/notify.env` on ORB/Pi; `~/.secrets/ot-guard-ntfy.env` on t4 |
| surgeon page password (`GATE_SALT`, `GATE_HASH`) | `~/.secrets/surgeon2-gate.env` on t4, written by `t4/srv-surgeon2/set-password.mjs` |
| LLM pool client token | file named by `LLM_POOL_TOKEN_FILE` (`~/.config/llm-pool/client.token`) |
| `ELEVENLABS_API_KEY`, `JEV_API_KEY` | `~/.config/orbox-demo/eleven.env`, `jev.env` on t4 |
| Neon API key | `~/.claude/secrets/neon_api_key` on t4 (read by `ot-heartbeat/vendor/neon-select.mjs`; the Neon project id in that file is not a secret) |
| Sarvam key | file named by `SARVAM_SA_KEY_FILE` (ot-drain) |
| `DATABASE_URL`, `AI_GATEWAY_API_KEY`, `VERCEL_OIDC_TOKEN` | Vercel/env for the demo; not committed |
| Mindray login (`mindray.env`) | on the OR Box hosts; not committed |
| Scribe keys, R2 keys, tailnet auth keys, GitHub tokens | personal env files / `~/.secrets` on each machine; ask V |

No value was replaced during the scrub: gitleaks and manual grep found no secret in the copied files.

## Safety rules

- Do not put audio, video, images of patients, `.jsonl` captures, DB dumps or `.env` files in this repo.
- The demo's `track-a` case is pseudonymised (PX-71A); the `sim-lap-chole` case is simulated. Treat any real case as PHI.
- Do not restart services on t4 or the boxes without V.

---

## Earlier notes (Oct 2026)

### even-orbox-lab

Code and records of the ETA ORBOX thread (orbox-lead), which runs the OT recorders:

- **ORB2** (vinay-orb2): records OT2.
- **ORB3** (orbox3): the lab box.

No audio, tape, transcripts or patient data are kept in this repo. Those stay on the ORBoxes, on the clinical rail. The repo holds only scripts and the written orders, reports and verdicts.

### Layout
- **orders/** holds the written records:
  - lead orders: ORDERS-O*, ORDERS-R* and ORDERS-W*;
  - builder reports: O*-REPORT;
  - refuter verdicts: R*-VERDICT;
  - the ORBox design, kit and handover notes.
- **builder/o1..o5** holds the builder scripts:
  - o1 and o2: tests of noise removal and of picking the better mic.
  - o3 and o4: the deterministic lab scorer. scorer4 is lab scorer v4: faster-whisper with temperature=0.0 and no_repeat_ngram_size=3.
  - o5: the ORB2 case cutter. cutter_v1.py is rule v1.1.
- **refuter/**, **orb3-remote/r3,r4** and **orb2-cutter/r5** hold the refuter's independent scripts.
- **orb2-cutter/** holds the cutter and the R5 checker as deployed on ORB2 (~/orbox-lab/o5 and ~/orbox-lab/r5).
- **orb3-lab/** holds the ORB3 lab scripts from /var/lib/orb3-lab: runs 1-4, the room map and the OT scans.
- **metasurfer/** holds the repeatable warehouse SQL for EHRC OT bookings.

### Status (8 Oct 2026)
- Lab scorer v4 is adopted.
- The three OT-2 cases from 8 Oct have been cut into case packages on ORB2 (/var/lib/orbox-cases), and the refuter confirmed them (R5).
- The full story is in the Claude project docs claude/ETA-ORBOX-THREAD-BRIEF-07-OCT-2026.md and claude/ORB3-LAB-O1-R1-07-OCT-2026.md.
