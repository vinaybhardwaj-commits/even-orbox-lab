# ot-case-recon

Reconstruct everything said in an OT3 case from the roof mic's local tape plus the four labcap mics. Idempotent and resumable (every stage skips finished work).
See the docstring in `case_reconstruct.py`. Stages: `vad` (Silero, stores probabilities) -> `regions` (gap 1 s, pad 0.3 s, 1-30 s) -> `cut` (GCC-PHAT per region, lag track from
locks with z >= 12; weaker locks accepted only if within 0.3 s of the track) -> `send` (Sarvam on roof + best other mic within 3 dB, own ledger + cap; router twin on all cuts)
-> `diar` (Nemotron, 5-min windows) -> `report` (regions.jsonl, transcript.admin.md, SUMMARY.md).
Roof map: JSON `{"segments":[{"file_s","epoch","dur_s"}]}`, or `end-aligned:<epoch>` (an unverified assumption, flagged in SUMMARY.md).
Tests: `~/venvs/ot-drain/bin/python -m pytest -q -p no:cacheprovider tests`.

Caveats (refuter 9 Nov): region coverage of every speech span is exact only for one whole-file VAD run (Silero state depends on where it starts: a mid-file start gave a different
probability track and left a 2.3 s span uncovered); do not re-run `vad` on a partial window and expect the same regions. A strong lock (z >= 12) on a region shorter than 2 s must agree
with the lag track within 0.3 s (`choose_lag`); `--recut RID,...` re-decides labcap cuts for listed regions and moves changed ones to `superseded-N/` (never deleted), then `send` re-sends them.
`timeout.admin.md` prints the transcript line span actually sent to the scorer, not the padded scoring window. INR is the 0.49/min estimate, not a bill.
