# ot-audio-paths
Two OT audio paths + an A/B harness. Code: `ot_audio_paths.py` (numpy; tone path needs scipy via `~/wt/ot-vitals-p1/tools/ot-vitals`, override `OT_VITALS_DIR`).
- **Speech path** `speech_path(mics, speech_segments_s=...)`: per-mic 90 Hz high-pass -> stationary spectral subtraction (noise PSD from Silero speech-free audio) -> best mic per 0.5 s by speech-band SNR with hysteresis -> optional reference subtraction -> 16 kHz mono. Single-mic works.
- **Tone path** `tone_path(x, mic)`: NO suppression; ot-vitals comb events -> `{t, pitch_hz, level, mic, kind}`.
- **Alignment** `align_mics(...)`: calibration JSON (`cal-YYYYMMDD.json` or flat `{mic:{offset_s,drift_ppm}}`) else GCC-PHAT per 60 s block + line fit.
- **Harness** `ab_harness.py select|speech|sarvam|tone|report`, stages per venv (see its docstring). Data is kept under `~/eta-data/ot-audio-paths` (not git). Budget cap `OT_PATHS_BUDGET_INR` (150) is enforced before every request.
Tests: `~/venvs/ot-vitals/bin/python -m pytest tools/ot-audio-paths`.
