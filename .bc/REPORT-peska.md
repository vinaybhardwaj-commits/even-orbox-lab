# REPORT peska (16 Nov 2026), builder lane. Branch demo/peska, base a845dd1.
Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5). The commit trailer is the one the brief gives (Fable 5.2), as ordered.

## Environment
- t4, Tesla T4, `~/eta-data/orbox-staging/film/peska/.venv`: Python 3.10, torch 2.5.1+cu121, torchvision 0.20.1, transformers 4.30.2, mmengine 0.7.0, numpy 1.26.4, pandas, CLIP, surgvlp 0.1.1 (GitHub CAMMA-public/SurgVLP @ 85e8588, built with `--no-build-isolation` because its setup.py needs pkg_resources). CUDA works. No install or download was refused. The image backbone (torchvision resnet50) and Bio_ClinicalBERT downloaded on first load into `film/peska/torch-cache` and `hf-cache`.
- Used the owner's Mini copy as reference: `mini-copy/surgvlp_server.py`, `mini-copy/weights/PeskaVLP.pth`. The `surgvlp` package in `mini-copy/SurgVLP` is identical to the public one (diff of the package folders: no difference).
- Public download (seafile link in the README) kept: `weights/PeskaVLP.zip` 495,071,118 bytes (matches the Mini PeskaVLP.zip size), unzipped `PeskaVLP.pth` 533,960,814 bytes (matches the Mini .pth size).
- SHA-256 `PeskaVLP.pth`: d394be976dde11f7cf6014b903a29980099a802e7be8530906b07704c42149c8. The Mini copy and the public download give the SAME hash. SHA-256 of the zip: d82e27108ae4782652e663bfcfb0832f9af97201333b81401bb5a1f2dab712f0.
- Preprocessing: the server calls `surgvlp.load(...)` and uses its `preprocess`; that is the package `_transform`: Resize((360,640)) (height 360, width 640, no aspect keep), CenterCrop(224), ToTensor, Normalize(ImageNet). Same as "resize 360 x 640 then centre crop 224": no difference. Frames are exact-time ffmpeg JPEG (`-ss t -i clip -frames:v 1 -q:v 3`), as `run_peska_verify.py`. Scoring: unit-normalised embeddings, cosine x 100, softmax over `[claim] + NEG_BANK`, claim's value.

## Files
- `scripts/peska/peska_score.py` (scorer; takes `flock ~/gpu.lock` for the batch; run file has model hash, frame counts, thresholds, seconds), `scripts/peska/peska_compare.py` (against September files).
- Runs: `film/peska/runs/*.json`. Scored copies (P6): `film/peska/out/{sim-lap-chole,open-maxfac-hyled,blend-tape}/film-claims.json`. Added keys in `peska`: `fov_flag`, `n_frames`. No pack touched.
- Inputs: lap `captions-qwen/sim-lap-chole/derived/film-claims.json` (964 claims). Blend clips: the pack file was renamed by the caption lane to `film-claims.json.qwen-r1` during my work; I scored a copy of it (160 claims, `film/peska/inputs-open-qwen-r1.json`). Whole blend tape: `captions-qwen/blend-full/derived/film-claims.json` (1366 claims, appeared at 11:12). If the caption lane writes a newer clip file, rerun (about 75 s).

## Speed (whole run incl. frame extraction, model load, decoys)
lap 972 claims 283 s = 3.4 claims/s (8344 frame scores, 1260 frames embedded); blend clips 168 claims 74 s = 2.3/s; blend tape 1368 claims 274 s = 5.0/s (2057 frames). Scoring alone is fast; time is ffmpeg seeks.

## P3 sanity (32 claims + 8 decoys, 4 lap clips)
Phase 0 frames (10 over the clip, September rule), against the September per-clip files, 40 of 40 matched by clip and text:
- Largest |mean diff| 0.0117 (stump-suture "suture being tensioned..." 0.5515 Sept, 0.5398 t4). Largest |max diff| 0.0844.
- Verdicts: Sept claims 6 support / 5 uncertain / 21 reject; t4 6 / 4 / 22. One claim changes: early-field "smooth dark-red solid organ surface..." Sept mean 0.0052 max 0.0502 (uncertain, just over both lines), t4 0.0013 / 0.0098 (reject). Decoys: Sept 7 reject / 1 support; t4 the same 7 / 1.
- Small differences are expected: T4 GPU vs the Mini's device, JPEG decode.
Own-range frames (the Phase 0 claims carry no time range, so this is the whole clip at 1 frame/s, 150 to 450 frames per clip):
- claims 28 support / 1 uncertain / 3 reject; decoys 5 support / 1 uncertain / 2 reject. The max rule (>= 0.4) saturates over hundreds of frames: some frame always scores near 1 for any sentence. Largest diff to September 0.0992 (mean), 1.0 (max): expected, different frames.

## P4 own-range frames on the Qwen claims (1 frame/s of the claim's range, padded 2 s each side when under 3 s, at least 3)
| pack | claims | support | uncertain | reject | red flags | decoys (2 per clip) |
|---|---|---|---|---|---|---|
| sim-lap-chole | 964 | 354 | 69 | 541 | 11 | 7 support, 1 reject (of 8) |
| open-maxfac-hyled (clips, r1) | 160 | 13 | 2 | 145 | 41 | 2 support, 3 uncertain, 3 reject |
| blend tape (whole) | 1366 | 317 | 104 | 945 | 64 | 2 support (of 2) |
Decoys: whole-clip ranges, so many frames, and the max rule lets them through (lap: "thoracoscopic" on early-field mean 0.047 max 1.0; "arthroscopic shoulder" on stump-suture 0.36 / 1.0; open face: "arthroscopic knee" on mucosal-closure 0.53 / 1.0). The gate as set cannot be relied on for decoys at that range. Mean alone separates better (most decoy means 0.0 to 0.06, but some above 0.05).
Open face film: 145 of 160 reject and 41 red flags; the film is a mouth and face field, outside the training domain (laparoscopy), so rejects there say little. I did not change the thresholds.
10 rejected claims with the longest text (frames to look at; clip, claim_id, range s):
1. 01-gb-off-bed c062, 105-111 (162 chars)   2. 03-empty-bed-out c029, 120-125 (159)
3. 01-gb-off-bed c001, 0-4 (135)   4. 01-gb-off-bed c066, 125-129 (119)
5. 01-intraoral-dissection c021, 20-21 (119)   6. 02-haemostatic-packing c007, 6-7 (108)
7. 02-haemostatic-packing c002, 1-2 (106)   8. 01-intraoral-dissection c004, 3-4 (104)
9. 01-intraoral-dissection c028, 27-28 (104)   10. 01-intraoral-dissection c029, 28-29 (104)
(Long texts are rejected as a pattern: the sentence has many words against five short negatives.)

## P5 crop test (21 claims: every 96th lap claim, every 16th open-clip claim; centre crop vs whole frame padded black to a square)
Verdicts that change: 5 of 21.
- lap: 00-early-field c001 "instrument tip engages tissue at the hepatobiliary junction" support -> reject (mean 0.268 -> 0.0); 03-empty-bed-out c271 "Camera moves; field is obscured." support -> reject (0.157 -> 0.0).
- open: 00-drill-irrigation c033 "Surgeon's hand obscures view..." reject -> support (0.0 -> 0.348); 01-intraoral-dissection c015 "surgeon's cap and glasses obscure the view..." reject -> support (0.0 -> 0.158); 03-mucosal-closure c005 "needle holder repositions..." reject -> uncertain (0.0025 -> 0.048).
Counts, lap 6 support / 5 reject centre vs 4 / 7 pad; open 1 support / 9 reject centre vs 3 support, 1 uncertain, 6 reject pad. The crop decides more than a quarter of the verdicts; the centre crop cuts the sides of the frame (the lap frame is circular).

## Open problems
- The max >= 0.4 rule saturates on long ranges and on decoys; the verdict is range-length dependent. Report only; thresholds untouched.
- Scores on the open face film are off-domain for a laparoscopy-pretrained model.
- Blend clip claims: scored the r1 file; the pack file moved while I worked. Blend tape claims use tape time as t_rel (max 2057 s).
- Claims with no time range (Phase 0 claims, decoys) are scored on the whole clip.
- No decisions about badges taken; no screen built.
