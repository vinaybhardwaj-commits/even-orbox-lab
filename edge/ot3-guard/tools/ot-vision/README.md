# ot-vision (OT3 camera, P1)

Camera analysis + live viewer for ORB3 (orbox3). Spec: OT3 camera spec v0.1 (5 Nov 2026).

Rules held in code and tests: no frame is ever written to disk (memory only, latest-frame-wins); events only (JSONL);
cameras addressed by USB port path (`3-7`), never `/dev/videoN`.

## Parts
| file | role |
|---|---|
| `ot_vision/ot_cam.py` | `CameraOwner`: one camera by port path, ffmpeg MJPEG source (rgb24 640x360 on a pipe for analysis + MJPEG 640x360 on a second pipe for the viewer), 1.5 s warm-up discarded, reopen on loss re-resolving the port via sysfs |
| `frames.py` | `FanOut`: one-slot mailbox per subscriber, newest wins, drops counted |
| `analysis.py` | L1 light 1 Hz (luma, per-zone luma, `lamp_on`, `dark`); L2 motion 2 Hz (MOG2 if cv2, else frame difference) |
| `people.py` | L3 detector interface; ONNX Runtime CPU YOLOv8-style model if present, else stub "unavailable" |
| `events.py` / `health.py` | `~/ot-vision/events/<cam>/<YYYY-MM-DD>.jsonl` (IST days); `health/<cam>/health.json` every 30 s |
| `viewer.py`, `jpegsock.py` | HTTP viewer (basic auth, tailscale bind only, no-store); JPEG hand-off ot-cam -> ot-view over a unix socket (memory only) |
| `deploy/`, `scripts/` | `ot-cam@.service` (instance = role), `ot-view.service`, install/uninstall (`--dry-run`, host guard orbox3) |

`OT_VISION_HOME` overrides `~/ot-vision` (the units use `/var/lib/ot-vision`). Zones: `--zones z.json`
`{"zones": {"bed": [[x,y],...]}}` normalised; default one `room` zone. Event kinds: `light`, `motion`, `people`, `error`.
Camera B/C: a relay process only has to serve the same `<role>.sock` JPEG protocol (u32 length + JPEG); ot-view shows
"awaiting relay" for any role without a socket, and `CameraOwner` takes any `Source`, so a relay source slots in.

## Person model (OrbOrch installs; tests never download)
`pip install onnxruntime` for the system python, then place a YOLOv8n-class ONNX export (input 1x3x640x640, output
`1x84x8400`, class 0 = person) at `/usr/local/share/ot-vision/models/person.onnx` (or `OT_VISION_PERSON_MODEL`), restart
`ot-cam@a`. Without either, people events say `unavailable: ...` once and `health.json` shows the detector state.
OpenVINO: use `onnxruntime-openvino` and add its provider in `OnnxPersonDetector`; not wired in P1.

## Viewer
`/etc/ot-vision/view.env`: `OT_VIEW_BIND=<tailscale ip>`, `OT_VIEW_PORT`, `OT_VIEW_ROLES=a`. Login `/etc/ot-vision/view.token`
(root:root 0600; `token` => user `ot`, or `user:token`), delivered with systemd `LoadCredential`. The process exits 2 on
a wildcard, loopback or non-tailscale bind, or a credential file that is not root-owned/0600. Browser prompts for basic auth.
Put the stack behind tailscale only; do not expose over HTTP beyond the tailnet (basic auth is cleartext on the wire,
tailscale encrypts it).

## Tests / checks
`python3 -m pytest tests -q` (no cv2, no ffmpeg, no camera, no model needed); `scripts/cpu_estimate.py`;
`shellcheck scripts/*.sh`; `systemd-analyze verify` on copies of the units (instance copy for the template).
Not covered in P1 (needs the real host): `FfmpegSource` against a real C270, MOG2 path, ONNX model path.
