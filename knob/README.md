# OR Box Knob

A CrowPanel 1.46" rotary knob (ESP32-S3, round touch screen) that logs anaesthesia entries into the OR Box record. One knob per OT (knob1 = OT3). The OR Box sets the active case; the knob never switches case.

Path: knob → EHRC Wi-Fi → relay on vinay-orb2 (10.10.8.248:43150) → knob gateway on t4 (wss, own CA, a token per device, port 43148) → the demo app's `POST /api/anaes-record` (add and void only). The gateway also passes the knob's live position (cursor) to `POST /api/anaes-record/knob-cursor` so the Handover mirrors the knob, and answers `GET /status` (linked / last seen).

**Version 1.1 (25 Dec 2026).** The server files an entry that arrives after its case has closed, if it was made while that case was the active one and the record is unsigned. The knob keeps every refused entry, says so, and deletes it only when the server has stored it or a person removes it. The rules are in `firmware/.bc/SPEC-knob-late.md`.

After each change to the record, the knob or the gateway, run `knob-gateway/e2e/full-path.sh` on the app branch.

## Where each part is

| part | here | full history |
|---|---|---|
| Firmware (Arduino, ESP32 core 3.3.8, LVGL 9.1) | `firmware/` = branch `knob-fw/knob-late` @ 0d558b7 (version 1.1, spec and reviews in `firmware/.bc/`) | branches `knob-fw/master` (ff256e3, on the device since 26 Nov), `knob-fw/k1-cursor` (9f07869), `knob-fw/knob-late` |
| Flashing and provisioning (run on the Air) | `flash/` (`flash.sh` finds the knob by USB serial, checks the MAC, keeps NVS and LittleFS; `provision-air.sh` streams Wi-Fi passwords and the device token from their source machines at run time, nothing stored) | — |
| Gateway (Node + TypeScript, its own package) and relay | branch `or-box-demo/demo/knob-late` @ 6550fcd, folder `knob-gateway/` (runs on t4 since 26 Dec, built at f286dbf), relay in `knob-gateway/relay/`. The copy in `../demo/or-box-demo-preview/knob-gateway/` is older | branches `or-box-demo/demo/knob-gw*` |
| App side (menu, nav, OT binding, mirror map, tests) | branch `or-box-demo/demo/knob-late` @ 6550fcd: `src/lib/knob/`, routes `src/app/api/anaes-record/{active,knob-menu,knob-cursor,knob-status}`. Not on the preview yet. The copy in `../demo/or-box-demo-preview/` is older | branches `or-box-demo/demo/knob*` (`knob-j3` = golden.json for the 17-drug list) |
| t4 services | `t4/knob-gw-bench.service`, `t4/knob-bench.service` (config files with device tokens are not in the repo; see `config.example.json`) | — |
| Case (CadQuery) | `case/` scripts, `case/out/` STL/STEP for the A1 mini (three battery sizes) and preview renders | — |
| Small tools | `tools/leds_off/` (turns the LED ring off), `tools/fontbuild/` (icon font build) | — |
| 3D explainer (knob + battery + XIAO ESP32-S3 Sense camera/mic) | `docs/knob-3d-model.html` | — |

Secrets (Wi-Fi passwords, device tokens, the CA key) live in the knob's NVS, in gitignored `secrets.*` files and on the Yoga in `~/.config/knob-gateway/`, never here. `flash/ca.crt` and `firmware/certs/knob-ca.crt` are the public CA certificate.
