# ot-multimic-stt

Same-moment transcription of all six OT3 microphones (roof TONOR tape + five labcap mics), a daily runner, a Sep-baseline comparison and a running scorecard.
New code only; ot-drain, labcap and room-recorder are imported/read, never changed.

| file | role | python |
|---|---|---|
| `mm_plan.py` | blocks of a day (same packer as ot-drain), roof word counts, test windows | any |
| `mm_audio.py`, `mm_align.py`, `mm_cut.py` | decode, GCC-PHAT aligner, per-mic cut + sidecar | numpy (`python3`) |
| `mm_send.py` | Sarvam (ot-drain `Gateway`, saaras:v4 codemix) + local router twin, ledger, own INR cap | stdlib + `~/.venv-sarvam` |
| `mm_score.py` | per-mic metrics, RESULT.md | stdlib |
| `mm_baseline.py` | Sep single-mic baseline: gate summary, v3 join, day selection, cut | stdlib (+numpy for cut) |
| `scorecard.py` | per-day per-stream history + `latest.md` (bootstrap CI over case days) | stdlib |
| `mm.py` | CLI: `plan cut send score baseline-summary baseline-plan baseline-cut baseline-score` | both |
| `run_daily.sh` | cut -> Sarvam (cap INR 50/day) -> router twin -> scorecard for one IST day | both |

Layout: `~/eta-data/ot3-6mic/<IST date>/<seg_id>/<mic>.flac|.cut.json|.sarvam.json|.mini.json`; ledger `~/eta-data/ot3-6mic/ledger/send.jsonl` (no text).
`seg_id` = `<chunk_id>_b<block_idx>`, identical to the ot-drain block of that chunk, so roof words come from the ot-drain transcript.

Alignment: labcap file-name times are not exact. Each part of a block is located by GCC-PHAT against the roof, +-3 s around the last good lag
(pi-cond +-4 s around 1.5 s). z < 6 (z < 9 for refs under 2 s) is "unaligned" and is not cut or sent. A +-150 s wide fallback was tried and removed
(false locks at -206 s with z up to 130).
Hallucination guard: a token repeated more than 3 times in a row counts 3 (one pi-diag cut returned 725 words with 12 distinct).
Nothing is deleted: re-cuts move old files to `<seg>/superseded-N/`.

Tests: `~/venvs/ot-drain/bin/python -m pytest -q -p no:cacheprovider tests`.

## Definitions (fix1, 8 Nov, after the oref verdict)
- Minutes everywhere = UNPADDED gated speech: Silero gate segments intersected with the block parts (`mm_plan.speech_in_block`), never padded block seconds.
- Loop guard: runs > 3 of one token collapse; a block whose repeated-trigram share is > 0.5 is a "loop" block: counted, reported, excluded from words and minutes.
- Primary metric = confirmed words (a token type present, count-capped, in >= 1 other mic of the same block); raw words are the second column. Best-of-6 and wins use confirmed words.
- The empty rate is always reported next to words; roof vs mic2 gets per-block wins/ties/losses and an exact two-sided sign test.
- v3 vs v4 (Sep baseline): different scripts, so only counts per speech-minute are compared, never word strings.
- No constants from other lanes (the old 114 / 97.5 are gone); every number comes from data. Old outputs are kept as `*.v1.*`.
