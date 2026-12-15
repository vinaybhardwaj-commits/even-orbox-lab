# ot-noise
OT room noise catalogue: scans room audio, writes an event JSONL of noise sources (what to filter) next to the keep classes (speech, monitor beeps/alarms), plus a summary markdown. The catalogue is numbers; with `--snippets DIR` it also keeps per-event FLAC clips (V ruling: keep data; bounded by `--snippet-cap-gb`, default 5; highest confidence first, per-class counts capped). Transcripts from Sarvam, if any, go under ~/eta-data, not git.

    SPEECH_GATE_MODEL=<silero_vad.onnx> nice -n 10 ~/venvs/ot-drain/bin/python tools/ot-noise/ot_noise.py <piece dir> --mic ot2 --out ~/eta-data/ot-noise --since 2026-10-29T18:30:00 --jobs 3 --summary summary.md
    ~/venvs/ot-drain/bin/python -m pytest tools/ot-noise -q      # ~25 s, synthetic signals per class + mixture precision/recall + snippet export/cap test

Inputs: any dir tree of `.webm/.flac/.wav` pieces whose names start `YYYYMMDDThhmmss` (UTC): OT2 tape pieces and labcap FLAC segments (pass `--mic <role>`); raw `.pcm` s16le 16 kHz via `ot_noise.decode`. Silero speech gate (ot-drain `speech_gate.py`, onnxruntime) when available, else a harmonic-comb heuristic (`--vad heuristic`).
Output: `events-<mic>.jsonl` (per piece, resumable), `pieces-<mic>.jsonl` (meta), `events-<mic>.final.jsonl` (cross-piece ventilation steps, unknown clusters).
Row: start_utc end_utc source mic class confidence band_db[8 x 1 kHz] level_dbfs keep + class extras.

Detectors (thresholds are constants at the top of ot_noise.py): ventilation = floor (rolling p20 of block p10, ~30 s) segments + steps >= 6 dB; mains_hum = 50 Hz lines >= 10 dB over neighbours, >= 3 harmonics incl. 2 odd, 4 s windows; suction = steady (frame std < 2 dB) HF excess >= 5 dB in >= 4 bands, >= 3 s, not speech/tone; esu = 4-8 kHz excess >= 10 dB with harmonic comb (cepstral prominence >= 9) and sharp onset; impact/clatter = broadband 2-8 kHz transients (<= 250 ms; >= 3 within 3 s = clatter); thump = 20-200 Hz transient with no HF; steady_tone = tone >= 5 s off the 50 Hz grid; music = changing sets of stable peaks (low confidence); unknown = unexplained excess >= 6 dB clustered by band shape (k-means, k=6). Keep: speech; monitor_beep = rhythmic chain (>= 5 tones, pitch +-8 Hz, IOI ratio 0.8-1.25); monitor_alarm = >= 3 tones >= 0.35 s within 8 s.
Monitor-tone approach adapted from `tools/ot-vitals` (narrowband tone, pulse ladder 540-820 Hz around 655 Hz); its comb extractor costs 35 s per piece, this tracker ~1 s.
No ground-truth labels exist for real OT audio: classes are heuristic candidates.
