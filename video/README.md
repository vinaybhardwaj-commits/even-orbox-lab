# Surgery to text: video side (lab code)

Nothing here is a production pipeline. These are the lab pieces behind the demo's film narration and the planned "surgery to text" product (film in, written account of the operation out, for laparoscopic, robotic and open surgery).

| folder | what it is | where it ran |
|---|---|---|
| `../demo/or-box-demo-preview/scripts/build-captions.mjs`, `check-captions.mjs` | Film narrator: Qwen3-VL 235B (Bedrock, ap-south-1) reads 1 fps frames in windows and writes timed captions; recipe M1 (two passes plus instrument naming by look) | t4 |
| `drive-survey/scripts/` | Survey of the surgical films on Drive: which files are surgery, what kind, model pass and referee, record completeness against the hospital OT note | t4 |
| `surgvlp-lab/` | PeskaVLP scorer service (`surgvlp_server.py`, `POST /inference`) and the case-370124 scoring scripts. The SurgVLP code and weights are third party, CC BY-NC-SA 4.0 (non-commercial), and are not copied here. Ruled out as a claim guard on 16 Nov 2026 | Mac Mini `~/dev/surgvlp-lab`, port 8087 |

Related code elsewhere in this repo:

- Room audio to text (OT): `pipeline/main-tools/tools/ot-drain` and `ot-speech-gate` (Silero gate, Sarvam STT), `edge/ot-vitals-hl7/tools/ot-multimic-stt` and `pipeline/ot3-6mic-stt` (6-mic STT), `pipeline/ot3-case-recon/MANIFEST.txt` (case reconstruction; the manifest says which folder holds each file).
- Surgeon's spoken note to OT note: `demo/or-box-demo-preview/src/lib/note-agent/`.

Design records (in the claude.ai ETA project): `Even-OR-Box-Surgical-Video-AI-Briefing.md` (13 Nov 2026) and `ORBOX-SURGERY-TO-TEXT-DIRECTION-17NOV.md`.
