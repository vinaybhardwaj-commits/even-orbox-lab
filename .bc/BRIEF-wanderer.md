# BRIEF wanderer (Builder, Sonnet). Same worktree and branch as BRIEF-scores. Do this AFTER BRIEF-scores is committed. Same rules, same Do-not list.

## Goal
Add the Wanderer 2013 unplanned-ICU model to the risk block (PACU and Night) and to docs/RISK-SCORES.md. Owner decision 12 Nov 2026: use this model and improve on it later. Computed by code only.

## Known facts (read from the paper by the orchestrator, Anesthesiology 2013;119:516-24, doi 10.1097/ALN.0b013e31829ce8fd, Table 3)
probability = 1 / (1 + e^-(c + sum beta*x)), constant c = -7.193. Betas:
erythrocyte units (count) 0.092; norepinephrine given 0.917; epinephrine given 2.295; vasopressin given 0.845; central line 0.718; arterial line 1.983; arterial line 90-min delay 0.183; average heart rate (per beat/min) 0.018; MAP episodes < 65 mmHg (count) 0.018; any intra-operative labs 0.414; SpO2/FiO2 ratio < 1 0.401; ASA class (1-5 scalar) 0.409; emergency case 1.699; age (years) -0.005; high-risk surgical service 0.362; case length (minutes) 0.003.
Definitions from the paper's Methods:
- Average heart rate: mean across the anaesthetic after artefact filtering.
- MAP episodes < 65: iterate 6-minute blocks; median of all MAP values (cuff and invasive) in each block; count blocks whose median is < 65.
- Arterial line: invasive MAP values (> 25 and < 180 mmHg) present. 90-min delay: no invasive values for 90 min from induction, then they appear.
- Central line: documented placement or presence.
- SpO2/FiO2: 5-minute blocks; median SpO2 and median FiO2, each needing at least 3 values in the block; ratio per block; minimum ratio across blocks; flag when < 1. Use both as percentages (SpO2 97, FiO2 50 gives 1.94). The paper does not state units; record this reading in the doc as ours.
- High-risk service at the source hospital: vascular, thoracic, transplant, radiology, neurosurgery, general surgery.
- Case length: start of continuous care to patient leaving the room. Use the patient window.
- Paper's screening threshold: 5 % predicted probability (sensitivity 0.86, specificity 0.80, PPV 26.3 %, NPV 98.6 %). AUC 0.905 on the derivation data, 0.809 by bootstrap at case end. Internal validation only. The model was built for unplanned admissions (planned ICU cases were removed).

## Input rules
- From the pack rows (after the existing bounds): average HR, MAP<65 episode count, arterial line, 90-min delay (induction = patient window start), case length, SpO2/FiO2 (FiO2 from the ventilator track if the pack has it; if not, the input is not held).
- Central line: true when the CVP wave channel has data, or the note/speech documents one.
- Age, ASA (with meta.fill.asa as in BRIEF-scores), emergency (pack meta if present).
- High-risk service: map from procedure/specialty: craniotomy = neurosurgery = yes; FESS (ENT), knee replacement (orthopaedics), facial repair (maxillofacial) = no. Put the map in one table in risk.ts.
- Erythrocyte units, norepinephrine, epinephrine, vasopressin, any labs: look in the saved OT note, then meta.anaesthesia, then speech spans (drug names: noradrenaline/norepinephrine/norad, adrenaline/epinephrine, vasopressin; "units of blood / PRBC / packed cells"; "ABG / gas / sent labs"). Only a clear statement that it was given counts. Nothing found = term is 0, and the block lists that input under "Not in this record". Do not add fill values for these.
- An input that is not held contributes 0 and is listed under "Not in this record".

## Screen
Risk block gains: "Unplanned ICU admission (Wanderer 2013): NN %" , the paper's 5 % screening line as "Screening threshold 5 %", the inputs that fed it in a compact list (value, source mark or time), and the list of inputs not in this record. Night questions about ICU answer with this figure plus SAS/SASA. No hedge words.

## Verify (fail on the BRIEF-scores head, pass on yours)
WM1: all-zero inputs with age 0 gives 1/(1+e^7.193) = 0.000751 (4 s.f.). WM2: a hand case: age 60, ASA 3, arterial line, average HR 80, 2 MAP episodes, case length 240, nothing else: logit = -7.193 + 1.983 + 1.227 + 1.44 + 0.036 + 0.72 - 0.3 = -2.087, p = 0.1104. WM3: each beta alone moves the logit by exactly its value. WM4: 6-minute block counting on a synthetic series. WM5: SpO2/FiO2 needs 3 values per block. WM6: speech "noradrenaline started" sets norepinephrine; "no pressors needed" does not. check-ui: figure renders on PACU and Night for all four staging packs; not-held inputs listed. Full typecheck, lint, build, check-packs, check-ui.
Shots: cranio-pacu-risk-icu, fess-night-risk-icu.

## Output
Append to .bc/REPORT-scores.md a section "Wanderer", max 20 lines: checks, per-case table (every input with value and source, logit, probability), which inputs were not held per case, anything in the data that contradicts this brief. Commit with the trailers.
