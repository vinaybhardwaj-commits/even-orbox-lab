# REPORT note-agreement pilot round 2: naming the steps (17 Nov 2026), builder lane
Served by: Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`) built and ran this. Step lists: `claude-opus-5-5` through the t4 pool (pool reported that id; operation name only as input). Frame reader: `qwen.qwen3-vl-235b-a22b` on Bedrock direct (profile `bedrock`, temp 0.2). Pass A and scorer: `claude-sonnet-5-5` through the pool. No other model. Files: `~/eta-data/orbox-staging/film/note-pilot/round2/` (`index.html`, `summary.json`, `analysis.json`, `<case>/named-account.json|md`, `steplists/`, `no-note-check.txt`, `PROGRESS.md`). Scripts `scripts/notepilot2-*`.

## Per case: windows (60 s, 12 frames), pass B with the true list
| | C118 | C104 | C121 | C224 | all |
|---|---|---|---|---|---|
| windows read | 60 | 99 | 86 | 181 | 426 |
| with a step id | 93.3 % | 98.0 % | 98.8 % | 92.8 % | 95.3 % |
| `none of these` | 1.7 % | 0 | 0 | 0 | 0.2 % |
| `cannot tell` | 5.0 % | 2.0 % | 1.2 % | 7.2 % | 4.5 % |
| named account segments (>=2 windows in a row) / minutes | 12 / 40 | 20 / 57 | 20 / 59 | 37 / 127 | 89 / 283 |
| steps of the list used / in list | 5 / 15 | 6 / 15 | 4 / 17 | 8 / 15 | |
| order breaks (late step before early) | 4 | 6 | 9 | 24 | 43 |
| repeat run (every 3rd window): same answer | 75 % | 85 % | 86 % | 95 % | 88 % (126/143) |
| pass A (text only): claims given a step id | 0 of 114 | 28 of 158 | 0 of 154 | 3 of 357 | 31 of 783 |
| pass A vs B, where both name: A step is one of B's steps over the claim | n/a | 15 of 28 | n/a | 1 of 3 | 16 of 31 |
Pass A: the round 1 claims are literal ("a rod dissects tissue"), so Sonnet gave `cannot tell` to 685 and `none` to 67 claims. The text route cannot name steps.

## Decoy run (invention measure): every 3rd window, step list of another operation of the same access (hernia: cholecystectomy; gynae: appendicectomy)
Shared steps were fixed before any run by a category written into the Opus prompt (port entry, inspection, haemostasis, wash, port removal = shared; all else `other`).
| | C118 | C104 | C121 | C224 | all |
|---|---|---|---|---|---|
| decoy windows | 20 | 33 | 29 | 61 | 143 |
| non-shared decoy step named (invented) | 14 | 27 | 29 | 46 | 116 |
| shared decoy step named | 6 | 4 | 0 | 12 | 22 |
| `none`/`cannot tell` | 0 | 2 | 0 | 3 | 5 |
| invention rate | 70 % | 82 % | 100 % | 75 % | 81 % |
| by confidence (invented / n): high | 14/20 | 27/33 | 29/29 | 46/60 | 116/142 |
| medium or low | 0 | 0 | 0 | 0/1 | 0/1 |
| same windows, true list: step named | 19/20 | 32/33 | 29/29 | 55/61 | 135/143 |
The reader answered `high` in 142 of 143 decoy windows. Confidence does not separate real from invented naming.

## Round 1 against round 2 (same 95 note statements, same scorer, run 1; scorer prompts unchanged, `scorer-diff.txt`)
| | covered | partly | not in account | not visible | claims supported | contradicted | silent | repeat diff note / claims |
|---|---|---|---|---|---|---|---|---|
| C118 round 1 | 2 | 5 | 7 | 3 | 21 | 0 | 93 | 5 / 6 |
| C118 named alone | 1 | 5 | 2 | 9 | 12 | 0 | 0 | 1 / 0 |
| C118 named + r1 | 3 | 6 | 3 | 5 | 39 | 0 | 87 | 1 / 4 |
| C104 round 1 | 1 | 4 | 13 | 8 | 19 | 7 | 132 | 2 / 14 |
| C104 named alone | 5 | 6 | 8 | 7 | 19 | 0 | 1 | 7 / 0 |
| C104 named + r1 | 5 | 2 | 9 | 10 | 37 | 0 | 141 | 4 / 11 |
| C121 round 1 | 0 | 9 | 8 | 4 | 12 | 0 | 142 | 2 / 17 |
| C121 named alone | 3 | 2 | 12 | 4 | 20 | 0 | 0 | 0 / 1 |
| C121 named + r1 | 1 | 7 | 9 | 4 | 26 | 0 | 148 | 0 / 2 |
| C224 round 1 | 0 | 5 | 15 | 11 | 33 | 0 | 324 | 6 / 16 |
| C224 named alone | 5 | 2 | 15 | 9 | 31 | 6 | 0 | 0 / 0 |
| C224 named + r1 | 5 | 3 | 10 | 13 | 62 | 1 | 331 | 4 / 12 |
| all round 1 | 3 | 23 | 43 | 26 | 85 | 7 | 691 | 15 / 53 |
| all named alone | 14 | 15 | 37 | 29 | 82 | 6 | 1 | 8 / 1 |
| all named + r1 | 14 | 18 | 31 | 32 | 164 | 1 | 707 | 9 / 29 |
Note: the "not visible" class moves between 26 and 32 with the same statements, so that class too is judge noise (the judge sees a different account each time).

## Picture check (10 named segments per case, seed 20261117 + case no. + 1000, 6 frames across each; sheets in `<case>/check/`, my own reading)
- C118 7 yes / 0 no / 3 cannot tell; C104 2 / 0 / 8; C121 2 / 2 / 6; C224 4 / 3 / 3. Total 15 yes, 5 no, 20 cannot tell (of 40).
- The yes cases are distinctive steps: diagnostic survey, mesh in place, irrigation, colpotomy cup, a sealing device on an adnexal pedicle. The 5 no: a mobilised uterus labelled as pedicle sealing (C224), a colpotomy-cup view labelled uterine vessel sealing (C224), an empty pelvis after removal labelled ureter identification (C224), a static uterus with cup labelled uterine artery sealing and a handled uterus labelled adnexal division (C121). Cannot tell: dissection in fat or blood where the step list's sub-steps (medial, lateral, sac, cord) cannot be told apart in 6 frames.

## No-note proof, spend, faults
- `no-note-check.txt`: 0 hits for the note file in any `notepilot2-*` file; notes.json atime = mtime (14:32:37), never opened in round 2 (the scorer copy takes the 95 scrubbed round 1 statements from round 1 `agreement.json`). Pass B prompts: fixed system text + operation name + step list + `t=N s` labels + images; 712 prompts logged in `prompts-passB.jsonl` (chars, image count, sha256; the 20 `test` lines are the C118 repeat run).
- Spend (cap 40): step lists 1.27 (Opus price assumed 15/75 per M tokens) + pass B 2.25 (Qwen, 712 calls) + pass A 0.66 + scorer 2.60 = **USD 6.78**. Round 1 spend not included.
- Deviations: (1) the one-window test on C118 became the C118 repeat run (same settings). (2) The decoy list carries its own operation name in the prompt header. (3) Windows with fewer than 4 frames dropped: 17 (1/4/6/6). (4) No process killed by pattern; no Drive or Mini access.

## What the measure cannot say
- No ground truth for the step of a window; the picture check is my reading of 6 frames and mostly cannot separate neighbouring steps.
- "Covered" under the named account means the judge found the step name in the note's wording; it does not mean the step was done at that time (see the invention rate).
- 4 cases, 2 families; the decoy lists are one pair of operations; the repeat run is the same model at temp 0.2.

## Reading
Naming does move the score: the note statements judged covered go from 3 to 14 (of 95) and "not in account" from 43 to 31-37, and the repeat difference on note verdicts falls (15 to 8-9). But the reader names a step in 95 % of windows, with `high` confidence, and from the wrong operation's list it still names a non-shared step in 81 % of the windows (94 % when given the right list), so a named step is mostly list-driven, not evidence-driven. The picture check agrees: 15 of 40 named segments match, 5 clearly do not, 20 cannot be settled. The cost of naming is therefore a large share of unsupported steps (order breaks: 43 of 89 segments in 4 cases, worst in C224). Naming with this prompt should not go into a production account as fact. A usable version needs the reader to be rewarded for `cannot tell`, a check that a named step has its landmark structure and instrument in the frames, and an order constraint; to be tested again with the decoy run as the gate.
