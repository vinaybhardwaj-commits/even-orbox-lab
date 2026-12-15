# ot-speech-gate

Silero VAD as a pinned speech gate for the OT drain (OT-DRAIN W1.1). It reads a wav or any audio ffmpeg can decode
(webm tape chunks) and prints speech segments, speech seconds and the speech fraction as one JSON object. The result
is deterministic: the same input gives byte-identical JSON.

It runs on **onnxruntime only**. `torch` is never imported (a test asserts it); the `silero_vad` Python package is not
imported either, because its `__init__` imports torch. Only its bundled `silero_vad.onnx` is used, located without
importing the package. The segment rule (hysteresis, min speech, min silence, pad) is a clean re-implementation of
Silero's `get_speech_timestamps_from_probs` (silero-vad 6.2.3, no max-speech split) and a test checks it against the
installed Silero source on 600 random probability sequences (continuous and discrete levels).

## Install

```
cd tools/ot-speech-gate
uv venv --python 3.11 .venv
uv pip install --python .venv/bin/python --no-deps -r requirements-model.txt   # silero-vad, --no-deps: its dependency is torch
uv pip install --python .venv/bin/python -r requirements-dev.txt               # no silero-vad here, so torch is never resolved
```

Python >= 3.11, matching the repo CI; tested on 3.11.16 and 3.14 (48 tests pass on both). Nothing in the code needs 3.12; the
numpy pin is the repo's own 2.4.6 (numpy 2.5 requires 3.12).

`ffmpeg` is a system dependency (`apt install ffmpeg`); it is not a pip package. Tested with the system ffmpeg on
Ubuntu 22.04.

## CLI

```
python -m speech_gate in.wav [--threshold 0.5] [--min-speech-ms 250] [--min-silence-ms 100]     # JSON on stdout
python -m speech_gate --batch list.txt --out DIR [same options]                                   # one DIR/<basename>.json per path
```

Run from `tools/ot-speech-gate` (or with it on `PYTHONPATH`). `list.txt` has one input path per line; blank lines are
skipped; duplicate basenames are rejected. A model that fails the sha check, or an undecodable input, exits non-zero with a
message on stderr and nothing on stdout.

Parameters (defaults are Silero's own; **the drain threshold is not chosen here, W1.2 sets it out of sample**):

| option | default | meaning |
|---|---|---|
| `--threshold` | 0.5 | a 32 ms window with p >= threshold starts speech; speech continues until p stays below `max(threshold - 0.15, 0.01)` |
| `--min-speech-ms` | 250 | segments of this length or shorter are dropped |
| `--min-silence-ms` | 100 | a gap shorter than this is merged into one segment (gap counted from the first low window) |

Fixed, not options: 16 kHz, 512-sample windows with 64 samples of context, 30 ms pad on each side of a segment
(neighbours closer than 60 ms share the gap), CPU provider, one thread.

## Output

```
{"model":"silero_vad.onnx","model_sha256":"<64 hex>","threshold":0.5,"min_speech_ms":250,"min_silence_ms":100,
 "sample_rate":16000,"duration_s":300.0,"speech_s":41.2,"speech_frac":0.1373,"segments":[[1.2,3.4],[...]]}
```

Times are seconds, rounded to 1 ms; `speech_frac` to 4 decimals. Compact separators, key order as above, one trailing newline.
`speech_s` is the sum of the segment lengths (after padding), so it can exceed the raw above-threshold time by up to 60 ms per segment.

## Model integrity

`silero_vad.onnx` is taken from the installed `silero-vad` package (or from `SPEECH_GATE_MODEL=/path/to/copy.onnx` for a
vendored copy) and its sha256 is compared with the constant in `speech_gate.py` BEFORE it is loaded. Any other file is
refused (`ModelError`).

| item | pinned value |
|---|---|
| model sha256 | `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3` (`data/silero_vad.onnx` in silero-vad 6.2.3) |
| silero-vad | 6.2.3 |
| onnxruntime | 1.31.1 |
| numpy | 2.4.6 |
| soundfile | 0.14.0 (listed for the pin set; the gate decodes through ffmpeg, the tests write wavs with it) |
| Python | >= 3.11; tested on 3.11.16 and 3.14 |

## Decoding

Everything goes through ffmpeg: `-ac 1 -ar 16000 -f f32le`. ffmpeg's mono downmix is power-preserving
(0.707 L + 0.707 R), so two identical channels come out 3 dB louder than either; opposite-phase channels cancel. Tape chunks are mono.

## Tests

```
.venv/bin/python -m pytest -q          # 48 tests, ~15-45 s depending on load, synthetic audio generated in the tests, nothing read from disk
.venv/bin/python tests/mutate.py       # hand-rolled mutation check of the key branches; prints survivors
```

Known equivalent mutant: removing the `min(n_samples, ...)` clip on a non-last segment's pad (Silero's own line, kept for parity)
cannot change any output `gate_samples` produces; it only matters for `segments_from_probs` called with an n_samples inconsistent with the probabilities.

No audio file is in this module and none must be added: the public repo never holds audio.

## Limits

- Silero is a speech **detector**, not an audio-quality score. A high fraction means "voice-like energy present", not "good to transcribe".
- Noise caveat (OT-STT v2, then W1.2 on 144 whole 5-min chunks): **no threshold is clean.** The 0.20 in OT-STT v2 was a cut-off on the
  clip's speech FRACTION (recall about 0.5 on 30 s OT clips), not a value for `--threshold`. In W1.2 the best rule was "any Silero speech in
  the chunk" (speech_s > 0 at the default `--threshold 0.5`), with sensitivity 0.78 and specificity 0.84 on the held-out half (n 43, wide CIs).
  It still passes about 1 in 6 noise chunks and misses about 1 in 5 speech chunks. This module does not choose a gate.
- Gate at the segment level: a chunk with any speech passes, and the downstream step should use `segments` (send the speech spans)
  rather than treat `speech_frac` as a quality score.
- The synthetic "speech-like" test signal is a formant-filtered harmonic source; it exercises the pipeline, it is not evidence of recall on real speech.
- Single-file, CPU, single-thread (for determinism): a 5-min chunk takes about 6 s on one core of this box (~50x real time, measured while another job ran); use `--batch` and shell-level parallelism for pools.
- Determinism is for a fixed onnxruntime version, model sha and ffmpeg build; a different ffmpeg resampler can move times by a few ms.
