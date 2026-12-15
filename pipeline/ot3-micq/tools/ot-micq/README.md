# ot-micq - free local all-mic quality scoring (t4)

Scores every gated speech segment of every mic: **hearing** (speech-band SNR, DNSMOS P.835 SIG/BAK/OVRL), **voices** (Nemotron-3-Diarization per mic on the
same 5-min windows; frame DER against the leave-one-out consensus of the other mics; ECAPA silhouette / intra / inter cosine; best cosine + margin to the
clinician centroids, opaque ids), **transcribability** (local whisper twin on every segment: words/min, avg log-prob, no-speech prob, empty rate, agreement
between mics; router twin on a sampled subset because it takes 15-90 s per clip). Per-segment best mic, per-day roll-up. Nothing leaves t4.

| file | role |
|---|---|
| `micq_run.py` | day runner: `micq_run.py DAY [--stream ot3\|ot2\|ot3-old] [--router-segs N]`; resumable per chunk, idempotent |
| `micq_audio.py` | decode, labcap assembly, cross-correlation alignment (lag line per chunk, 3 blocks, drift) |
| `micq_metrics.py` | SNR, DNSMOS, word overlap, grids, consensus, DER, silhouette (pure maths) |
| `micq_engines.py` | real engines (whisper/router twins, Nemotron via the worker's engine class, ECAPA, centroid store) + `~/gpu.lock` flock |
| `sarvam_corr.py` | correlation of the local scores with the ot3-6mic lane's Sarvam words (read-only) |
| `run_chain.sh` | OT3 + OT2 + router sample + Sarvam correlation for one day |

Run with `~/eta-data/ot3-micq/venv/bin/python` (torch/nemo from the nemotron venv via a .pth file, plus onnxruntime + speechbrain; the production venv is untouched).
Output: `~/eta-data/ot3-micq/<IST day>/` (OT3) and `<day>/ot2/`: `segments.jsonl`, `day.json`, `RESULT.md`, `chunks/`, `cuts/<chunk>/<seg>/<mic>.flac|.asr.json`, `aligned/<chunk>/<mic>.flac`. Nothing is deleted.
Tests: `~/eta-data/ot3-micq/venv/bin/python -m pytest tools/ot-micq/tests` (GPU-free; engines mocked).

Choices to know: TitaNet-large is not on the box (no .nemo, HF/NGC fetch 401/404), so speaker separation uses ECAPA (the model the centroid store was made with).
WADA-SNR is not used; SNR is the segment's 100-4000 Hz power vs the chunk's 10th-percentile band floor. Test windows (6 Nov 16:30-17:05, 7 Nov 07:16-07:28 IST) are excluded.
DNSMOS: `sig_bak_ovr.onnx`, url + sha256 in `~/eta-data/models/`.

DNSMOS sanity: jfk.wav (clean) scores SIG 3.40 / BAK 3.03 / OVRL 2.69; with added noise BAK falls to 1.7 then 1.25, so the model works. OT room audio sits at the floor
(median OVRL ~1.1, p90 1.16 on 7 Nov), so DNSMOS has almost no dynamic range there and even anti-correlates with the band SNR (r -0.68, 7 Nov): treat it as a weak signal, SNR/whisper as the usable ones.
