# REPORT peska-bench (16 Nov 2026), branch demo/peska
Model that served me: Sonnet 5.5. Environment: t4, Tesla T4, `film/peska/.venv` (torch 2.5.1+cu121), PeskaVLP weights SHA-256 d394be97...149c8, GPU batch under `flock ~/gpu.lock` (665 s). Files in `film/peska/bench/`: sets.json, emb.pt, item_scores.json, results.json, table.md, named.json, sheets/ (36 PNG).
Scripts: `scripts/peska/bench_sets.py`, `bench_embed.py`, `bench_rules.py`, `bench_sheets.py`. Nothing else touched; no pack, no default, no threshold changed.

## Result in one line
No rule separates matched sentences from wrong ones on this film. Every AUC is 0.40 to 0.67; with these set sizes an AUC within 0.50 +- 0.04 is chance. No rule meets "N1 wrong-pass <= 5 %" and keeps more than 12 % of P-qwen.

## Check that the bench is sound
Re-scoring the 807 P-qwen claims at 1 frame/s with the bench code reproduces the earlier scorer run (runs/p4-sim-lap-chole.json): correlation 0.99999999, same verdict on all 807. So the numbers below are the model, not a pipeline fault.

## Sets (lap film only; seed 20261116; lists fixed in code)
- P-qwen 807 (of 964 Qwen claims: dropped generic lines such as camera, view, field obscured, smoke; kept those naming instrument, action or anatomy). P-gem 140 (September Gemini captions, same filter; the source has 148, so under 200).
- N1 240 = 48 other-operation sentences (knee and shoulder arthroscopy, thoracoscopy, cystoscopy, colonoscopy, open hernia, craniotomy, cataract) x 5 real claim ranges. N2 300 named claims placed in another clip. N3 287 swaps of instrument or action at the claim's own range (all P-qwen claims with a vocabulary word). N4 320 = 160 open-face claims x 2 lap ranges.
- Frames: exactly 5 per claim (range padded to 3 s; Qwen ranges are mostly 1 s, not 3 to 8 s: 885 of 964), on a 0.5 s grid. R0 also at 1 frame/s (the scorer's rule). Whole film embedded once: 2520 frames x 3 crops. R4 reference: 200 frames drawn from the film, seed 7.
- Crops: centre (package), pad (black square), circle (720 px square centred on the lap circle, found per clip; centre x 657 to 663 of 1280), mean3 (mean of the three scores).

## Table (AUC of P-qwen against N sets; wrong-pass at the threshold that gives N1 wrong-pass <= 5 %; share kept)
Best crop shown per rule; full 26 rows in `bench/table.md`.
| rule | crop | AUC N1 | N2 | N3 | N4 | wp N2 | wp N3 | wp N4 | kept Pq | kept Pg |
|---|---|---|---|---|---|---|---|---|---|---|
| R0 5 frames | centre | .478 | .571 | .401 | .606 | .01 | .08 | .01 | .03 | .06 |
| R0 1 frame/s | centre | .482 | .575 | .391 | .603 | .00 | .07 | .02 | .02 | .04 |
| R1 mean only | pad | .528 | .490 | .488 | .668 | .02 | .01 | .01 | .02 | .01 |
| R2 share p>=.5 | centre | .496 | .549 | .422 | .558 | .01 | .07 | .01 | .02 | .06 |
| R3a top-1 share | mean3 | .507 | .524 | .491 | .569 | .03 | .04 | .02 | .05 | .09 |
| R3b mean p vs swaps | pad | .525 | .485 | .506 | .667 | .01 | .01 | .00 | .01 | .02 |
| R4 z vs film | centre | .556 | .588 | .470 | .586 | .05 | .07 | .03 | .07 | .08 |
| R5 R3b and R4 | mean3 | .513 | .522 | .456 | .620 | .06 | .11 | .03 | .08 | .11 |
Current rule R0 at its own fixed thresholds (support if mean >= .05 or max >= .4), 5 frames: wrong-pass N1 34 %, N2 23 %, N3 46 %, N4 22 %, while it keeps 32 % of P-qwen and 47 % of P-gem. At 1 frame/s: N1 37 %, N2 25 %, N3 53 %, N4 24 %; keeps 36 % and 52 %. So even like for like (own range, no whole-clip decoys) one in three wrong-operation sentences passes, as often as a real claim. The frame policy changes the numbers a little (N3 46 to 53 %), not the AUC (.478 against .482).

## Rule named
Rule that keeps at least 2 % of P-qwen with the lowest N3 wrong-pass: R4 (z-score of raw similarity against the same sentence on 200 frames of the film), pad crop. At N1 wrong-pass 4.6 %: N2 6.3 %, N3 2.1 %, N4 2.8 %; keeps 2.1 % of P-qwen (17 of 807) and 2.9 % of P-gem. R1 pad and R3b pad have a lower N3 wrong-pass (1 %) but keep 1 to 2 %.
This is not a working gate. Its AUC is .47 (P-qwen vs N3) and .46 (vs N1): a real claim and a wrong one are equally likely to pass. Low wrong-pass here comes only from passing almost nothing. What it cannot do:
- cannot tell a grasper from scissors or a hook (N3 AUC .47; R3, built for exactly this, gets .41 to .51);
- cannot tell knee arthroscopy or a colonoscopy sentence from a laparoscopy sentence (N1 AUC .46 to .56);
- cannot tell a sentence from the wrong minute (N2 AUC .43 to .59).
Only N4 (open-face wording on a lap film) is partly separable: AUC .67 for R1 pad and R3b pad, .64 for mean3. That is a domain check on wording, not a check of what happens.

## Contact sheets (`bench/sheets/`, rule R4, pad crop)
kept-00..11 (12 of 17 kept P-qwen), rejected-00..11 (12 of 790), N3-passed (only 6 N3 items pass), N3-topscore (the next 6 highest N3 items, so 12 in all). Each: 5 frames, sentence, clip, range, score.

## Limits
- No human labels. P-qwen and P-gem are noisy positives (e.g. "instrument tip on tissue" holds anywhere), which depresses every AUC; but N1 is unambiguous and also sits at chance, and the matched set is the same one the gate would see.
- N2 can be true by chance (the same step recurs in another clip); N3 swaps can be true when the caption was wrong the other way round. Both push toward .5, not away.
- 5 frames of a 1 s claim are nearly one scene. The wrong-pass thresholds were fitted on N1 itself (in sample).
- Open-face film not benched beyond N4 (out of domain).

## Open problems
- PeskaVLP similarity on whole laparoscopic frames carries no usable signal about instrument names, actions or time. The failure is in the model's text side, not the rule: five rules and four crops all sit near 0.5.
- Untested here: crops on the instrument tip, longer clip-level video input, fine-tuning, a different model. Not in the brief.
- Gate v0 (badge on support) should not claim verification of film claims on this evidence.

## Sanity on the model's own task (script `scripts/peska/bench_sanity.py`, run file `bench/sanity.json`)
- Prompts: the repo has the 7 Cholec80 phase prompts in `SurgVLP/tests/class_prompt.txt` (used as read by `zero_shot.py`, same file in mini-copy and public). It has NO tool prompts; S2 uses our own 7 short tool sentences ("I use <tool> in the surgical field"), so S2 is not the published test. Pipeline = the package's: `surgvlp.tokenize` (max 77), 100 x cosine, softmax over the 7.
- S1, every 1 frame/s frame, centre crop, top phase share (then next):
  - 00-early-field (150 frames): clip and cut 34, calot dissection 17, retraction 15. Expected dissection/calot: wrong lead.
  - 01-gb-off-bed (240): dissection 35, retraction 26, clean and coagulation 19, clip and cut 15. Expected lead: right.
  - 02-stump-suture (420): clean and coagulation 42, clip and cut 35, retraction 15. Plausible (suture instead of clips).
  - 03-empty-bed-out (450): clean and coagulation 28, retraction 28, packaging 17, clip and cut 17. Late phases lead: right.
  Preparation is near 0 where it should be. Leads are broad (none above 42 %), so a coarse signal, not a sharp one.
- S2 (our sentences): irrigator is top in every clip (36, 30, 88, 62 %); hook and grasper almost never top, though a grasper is on screen throughout (grasper mean p 0.00 to 0.03). Tool names are not read from frames.
- S3, P-gem vs N1, first 8 words, R1 mean, circle crop: AUC 0.614 (n 140 / 240); the same cell with full sentences 0.592. Short sentences help by 0.02, the standard error is about 0.03. The best P-gem vs N1 cell in the whole table is 0.64 (R4 / R5), so P-gem carries a weak signal; P-qwen does not.
- Verdict: the model works on its own task only at phase level (2 of 4 clips clearly right, 1 plausible, 1 wrong), and not at tool or sentence level. Long free sentences are not the main cause: cutting to 8 words moves AUC by 0.02. No sign of a text-path fault: same tokenizer, length and file handling as the repo's evaluation, and the bench scores match the scorer to 1e-8. Phase-level text ("I use ... in ... phase") is what it was trained on; the claims we feed are not.
