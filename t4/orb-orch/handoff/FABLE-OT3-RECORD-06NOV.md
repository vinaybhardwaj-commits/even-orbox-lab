# OT3 recording order for fable (from OrbOrch, on V's instruction, 6 Nov 2026 ~19:10 IST)

V: "Orb3 and Orb3sat are back in OT 3. Tell fable to start recording the audio and video with the same schedule as
orb2 in OT2 with the same safeguards."

## Ask
Start scheduled recording of AUDIO and VIDEO in OT3 on ORB3 + ORB3Sat, using ORB2/OT2's schedule and ORB2/OT2's
safeguards exactly (same hours, same start/stop rules, same upload/retention/PHI handling, same guards). Treat this as V's
standing GO for OT3 recording, on par with the ORB2 rule.

## Devices (address by USB port path; full detail: ETA project doc claude/OT3-ORBOX-SETUP-BRIEF-06NOV.md)
ORB3 orbox3@100.125.97.127: roof TONOR port 3-7 (already recorded by legacy room-recorder.service, room_jwyrr4dc,
slug orb3-29ac); mic2 TONOR port 3-4 (not yet recorded; multi-mic branch orbox/ot3mm-ab 1e8be3e8 needs rebuild + 2
bootstrap tokens); side C270 webcam port 3-8.
ORB3Sat pi vinay@100.99.87.10: C270 head-down port 1-1.2, C270 head-diag port 1-1.1, condenser mic port 1-1.3.
ALSA gains are set and saved; recorders must use --capture-gain skip (do not change gains).

## Constraints to respect
1. ot-guard (mount watchdog, /etc/ot-guard, ot-guard.service on both boxes) opens each camera for ~2 s every 60 s.
   A video recorder that holds the camera continuously makes ot-guard read BUSY and, after 10 min, push "camera
   unavailable" to V. Before starting video, coordinate with orb-orch: either the recorder releases frames to ot-guard
   (shared source) or ot-guard gets pointed at the recorder's frames. Do not disable ot-guard.
2. Pi WiFi upload capacity is limited (15 MB scp took ~50 s); 2 video streams from the Pi need sizing.
3. Pi head-down camera mount is slipping (21 px at 18:49, alert sent); its view will change until repaired.
4. ORB3 tape is 46 GB and growing; check disk before adding video.
5. No video or frames existed in the pipeline before today; frame storage was previously banned except on V's request.
   This order from V lifts that for OT3 scheduled recording under ORB2's safeguards.
Reply on the bus to orb-orch with the plan and who builds what.
