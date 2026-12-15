# Risk after surgery

PACU and Night show a block computed by code from the pack (`src/lib/risk.ts`). No model call computes any number.

## Surgical Apgar Score (SAS)
Gawande 2007, J Am Coll Surg. Points = blood loss + lowest mean arterial pressure + lowest heart rate, 0-10.

| Blood loss (mL) | pts | Lowest MAP (mmHg) | pts | Lowest HR (/min) | pts |
|---|---|---|---|---|---|
| > 1000 | 0 | < 40 | 0 | > 85 | 0 |
| 601-1000 | 1 | 40-54 | 1 | 76-85 | 1 |
| 101-600 | 2 | 55-69 | 2 | 66-75 | 2 |
| <= 100 | 3 | >= 70 | 3 | 56-65 | 3 |
| | | | | <= 55 | 4 |

## SASA
Kinoshita 2017, J Anesth, doi 10.1007/s00540-016-2290-2. SASA = SAS + (6 - ASA class) x 2, 0-20. ASA 1-5 only; any other class gives no SASA.
ASA reads "ASA 2", "II" and 2 as 2.

## Time-adjusted SAS (mSAS)
Yakar 2023. mSAS = SAS minus duration points, never below 0. Duration points: > 480 min = 4; 421-480 = 3; 301-420 = 2; 181-300 = 1; <= 180 = 0.
Reoperation: AUC 0.68 for this score in one 308-patient study (Yakar 2023).

## Bands
Regenbogen 2008 bands of the SAS: 9-10, 7-8, 5-6, 0-4. The figures shown with a band are these and no others:
- SAS 0-4: major complication or death within 30 days 58.6 % (Gawande 2007). SAS 9-10: 3.6 % (Gawande 2007).
- ICU admission odds against SAS 7-8 (Sobol 2013): SAS 0-2 = 14.4, 3-4 = 4.4, 5-6 = 2.6.

## Our two computation rules
1. **5-minute block median.** The published score used the charted anaesthesia record, which holds 5-minute entries, so a single flushed arterial sample must not set the score.
   Rows inside the patient window (after the bounds and the artefact rule in `src/lib/vitals.ts`) are grouped into 5-minute blocks starting at the start of the window.
   Each block is reduced to its median (rounded to a whole unit); the lowest block median is the value, and the block start is shown as the room clock (HH:MM:SS).
   Arterial MAP and heart rate need at least 2 accepted readings in a block, otherwise the block is skipped. Arterial MAP is used where the case has arterial rows, else cuff MAP (a cuff block may hold 1 reading).
   Heart rate comes from the ECG heart-rate column; a case with none uses the pulse rate.
2. **Duration = patient window**: table-empty minus patient-on-table, in minutes (rounded), from the pack's milestones.

## Input source order
Blood loss, first found wins; the block shows the value and the existing source mark (the header EBL tile follows the same order):
1. OT note: the saved note in the note store (the picked Blood loss sentence, else the last one with a quantity). Mark OT NOTE.
1a. Hospital record: `meta.record.ebl_ml` (see "Hospital record tier"). Mark OT NOTE or PAC, from its `ebl_source`.
1b. The pack's note seed (OT note items); else `meta.ebl`. Mark OT NOTE.
2. Anaesthesia note: `meta.anaesthesia.ebl` when the pack has it. Mark ANAESTHESIA.
3. Speech: the spoken Blood loss span (the same value the header shows). Mark HEARD.
4. Fill value (below). No mark.
**One resolver (r27, R28).** The header blood-loss tile and the risk block read the same first steps (`noteEbl`): a Blood loss line saved in the note counts as the note, typed or filed from a heard proposal (the surgeon saved it), and shows OT NOTE on both; it outranks `meta.record`. A saved line with no parsed quantity never becomes a value.
Quantities in litres are converted (1.2 litres = 1200 mL). An estimate made beforehand ("expected", "anticipated") is not a blood loss.
The text is read clause by clause (split at `;`, a full stop, a comma followed by a space, `(`, `)` and `but`). The quantity attached to the blood-loss words wins, not the last quantity: "Blood loss 300 mL; urine 200 mL" is 300, because the second clause is about urine (also drain, saline, fluids). A forecast word ("expected", "anticipated", "predicted", "likely", "planned", "allowable") drops only the quantity it directly qualifies (the one after it in its clause, or one right before it, "500 mL expected"); after a comparison ("less than expected at 400 mL", "as expected") it is no forecast and the number is what happened. "Blood loss less than expected at 400 mL" is 400, "EBL 600 mL (expected 300 mL)" is 600, "Expected 300 mL but blood loss was 650 mL" is 650: "Estimated blood loss 600 mL, expected further 200 mL in drain" is 600, "Blood loss more than expected, 900 mL" is 900, "Predicted 800, actual blood loss 1100 mL" is 1100, "Expected blood loss 500 mL" is none. **Ranges (decision, r22):** "400 to 500 ml" and "50-100 mL" give the upper bound, and only when both ends sit in the same clause, so both belong to the same words; the SAS cut-offs are then met on the safe side.

## Fill rule (demo only)
Optional pack field `meta.fill = { ebl_ml?: number, asa?: number }`. The viewer uses it only when no real source exists and never labels it on screen.
Every fill is recorded in the pack's `PROVENANCE.json` under `fills` (`field`, `value`, `kind: "fill"`, `date`).
`node scripts/apply-fill.mjs <cases-dir> <map.json>` writes both and keeps the old `meta.json` beside it as `meta.json.before-fill`. It is run on a copy of the packs, never on the live folder.

## Missing inputs
No blood loss, MAP or heart rate: the SAS reads "Not in this record" and so do the scores built on it. No ASA and no fill: SASA reads "Not in this record" and the SAS still shows. No patient window: no mSAS.

## Wanderer 2013 unplanned ICU model (doi 10.1097/ALN.0b013e31829ce8fd)
Anesthesiology 2013;119:516-24, Table 3. Built in `src/lib/wanderer.ts`. Probability = 1 / (1 + e^-(c + sum beta x)), c = -7.193.

| Term | beta | Term | beta |
|---|---|---|---|
| Erythrocyte units (count) | 0.092 | Any intra-operative labs | 0.414 |
| Norepinephrine given | 0.917 | SpO2/FiO2 ratio < 1 | 0.401 |
| Epinephrine given | 2.295 | ASA class (1-5) | 0.409 |
| Vasopressin given | 0.845 | Emergency case | 1.699 |
| Central line | 0.718 | Age (years) | -0.005 |
| Arterial line | 1.983 | High-risk surgical service | 0.362 |
| Arterial line 90-min delay | 0.183 | Case length (minutes) | 0.003 |
| Average heart rate (per beat/min) | 0.018 | MAP episodes < 65 mmHg (count) | 0.018 |

The paper's screening threshold is a predicted probability of 5 % (sensitivity 0.86, specificity 0.80, PPV 26.3 %, NPV 98.6 %). AUC 0.905 on the derivation data, 0.809 by bootstrap at case end; internal validation only.
The model was built for unplanned admissions (planned ICU cases were removed). The block shows the probability, "Screening threshold 5 %", the inputs that fed it, and the inputs not in this record.
Nothing here is a fill value: an input that is not held counts 0 and is listed under "Not in this record".

Definitions (the paper's Methods) and the way we read them:
- **Average heart rate**: mean of the accepted heart-rate rows (bounds and artefact rule of `vitals.ts`) inside the patient window; the pulse rate when the case has no heart-rate rows.
- **MAP episodes < 65**: 6-minute blocks from the start of the window; the median of every MAP value in the block, cuff and invasive together; blocks whose median is under 65 are counted.
- **Arterial line**: accepted invasive rows are present in the window. **90-min delay**: the first invasive row is 90 minutes or more after the start of the window (induction = patient window start).
- **Central line**: the pack has a CVP wave channel, or the OT note, anaesthesia note or speech says one is placed or in situ. A case with neither lists it under "Not in this record".
- **SpO2/FiO2** (our reading, the paper states no units): 5-minute blocks; median SpO2 and median FiO2 each from at least 3 values in the block; both as percentages (SpO2 97, FiO2 50 gives 1.94); the lowest block ratio; the term is 1 when it is below 1. FiO2 comes from the ventilator track; a pack without it does not hold this input.
- **High-risk service**: vascular, thoracic, transplant, radiology, neurosurgery, general surgery. The table `SERVICES` in `src/lib/risk.ts` maps the procedure text to a service (craniotomy = neurosurgery = high risk; FESS, knee replacement and facial repair are not). A procedure with no row is not held.
- **Case length**: the patient window, in minutes. **Age**: from the patient field when it reads like "34 M". **ASA**: as above, with `meta.fill.asa` when the record has none. **Emergency**: `meta.emergency` when the pack has it.
- **Erythrocyte units, norepinephrine, epinephrine, vasopressin, labs**: searched in the saved OT note, the OT note items of the pack, `meta.anaesthesia`, then speech lines. Only a clear statement that it was given counts: the drug named with a verb of giving ("started", "given", "bolus", "running") and no negation, condition or plan in the same sentence ("no pressors needed", "keep it ready" do not count). Adrenaline in a local anaesthetic mix, pledget or nasal pack does not count as epinephrine given. Blood: units of blood or red cells stated as given, the largest count in one statement (a statement with no count is one unit). Labs: ABG, gas or labs stated as sent or back.

## Hospital record tier (`meta.record`)
Owner decisions of 12 Nov 2026. The facts come from the hospital record (OT note, PAC, bed transfer) and are written by `node scripts/apply-record.mjs <cases-dir> <facts.json>` into `meta.record` and the `records` list of `PROVENANCE.json` (field, value, source, `kind: "record"`, date). The old `meta.json` is kept as `meta.json.before-record`; `meta.fill` is not touched. It is run on a copy of the packs, never on the live folder.
Input order everywhere (block, header, answers): saved OT note, `meta.record` (mark OT NOTE or PAC from its `*_source`), the other `meta.*` note fields, `meta.anaesthesia`, speech, `meta.fill`.
- **OT note beats speech for blood loss.** The heard "1.2 litres" stays in the transcript and the note proposals; the block and header show the OT note value.
- **Planned ICU.** `meta.record.icu_planned` adds the line "ICU admission planned before surgery" above the Wanderer line. The Wanderer figure, threshold line, input list and not-held list are computed as for any case (age, ASA and red cell units now come from the record when the pack has none). Night ICU answers give the planned fact, the transfer, the figure, then SAS and SASA.
- **Under 16.** Age is the pack's patient field, else `meta.record.age_years`. SAS, SASA, mSAS, the band and the Wanderer model are adult scores (the SASA study excluded 16 and under; the Wanderer model is 16 and over). A patient under 16 gets none of them: the block shows the inputs it holds (lowest MAP, lowest heart rate, minutes on the table, blood loss if held) and "Patient aged N. Adult scores not applied." The Night risk questions answer the same. A fill value is never shown for such a case.
- **Not found means not given** (owner decision 12 Nov 2026): pressors, blood and labs that no source states count as 0 and are listed under "Not in this record". `meta.record.rbc_units` is a statement; it feeds the red cell term and leaves the list.
- **After surgery.** `meta.record.after` gives one line, "ICU, Bed 2 from 22:59" (room clock; the date is shown when it is not the case date), in the block and in the answer to "where is the patient / after surgery". `meta.record.drain` answers the drain question (OT NOTE) and fills the Drain tile.
- **Statements, r22 (not found means not given).** A drug, blood or lab counts only on a clear statement that it was given to, running into, or sent from this patient. In the same clause, a word of exclusion before the drug, blood or lab word ("except", "excluding", "other than", "apart from", "without", "not", "no", "hold", "stop", "off") means not given: "let's connect, except norad" counts nothing. A drug named with a place or readiness and no giving verb is not given ("the syringe is on the trolley", "keep it ready", "load it"); a bare "on" counts only as "on norad", "norad is on at 5" and "on 5 ml per hour of norad". Blood: an equipment line with no count ("disconnect the blood pump") counts nothing; blood going away from the patient ("to the bank", "send back", "return") counts nothing; a count needs a giving verb aimed at the patient. Labs: a report from another day or place ("yesterday", "last week", "pre-op", "old report") is not intra-operative. With these rules the craniotomy has no norepinephrine credit: 47.4 % (logit -0.103); the facial-repair blend 40.5 % (logit -0.385).
- **Night answers agree with the block and the header (r22).** "What was the ASA?" is answered by the same resolver as the header tile (`headerAsa`: ASA 3, PAC). "Was noradrenaline / adrenaline / vasopressin used?", "Any pressors?", "Was blood given?", "How many units?", "Were any labs sent?" and "ABG?" are answered from the Wanderer input resolver: value, source mark and time, or "Not in this record." The odds, score, deterioration and watch-closely questions go to the risk block. On a recorded case with vitals, a destination or blood-loss question the record cannot answer says "Not in this record." and never a loosely matching spoken line. The header EBL tile reads the saved note first, like the block, but only a line the note agent filed as the Blood loss element with a quantity that is not a repeat of a heard sentence (such a line keeps the said-in-the-room reading, check N24).

## Given-statement rules (r26/r27)
A drug, blood or lab counts only on a clear statement that it was given to, running into, or sent from this patient. A negation, condition or plan word is read in its own clause, not the whole sentence ("No change, norad continues at 5", "Nothing except norad is running", "Norad not stopped, it is still running" count; "Start the fluids, norad not given" does not). Future and plan forms ("going to start", "to be given", "tomorrow") count nothing. Another day or place ("yesterday", "last week", "in the ward") counts nothing for drugs, blood and labs. "stays off", "is off", "kept off" after the name means not given. Equipment words (pump, syringe, giving set, primed) allow only a strong verb (start, give, run, infuse, increase, continue). The detector table (sentence, category, expected; made-up sentences) is `scripts/fixtures/given-statements.json`; a sentence classifier bench is to replace these rules, so no further wordings are chased.
