# BRIEF scores (Builder, Sonnet). Worktree ~/wt/demo-scores, branch demo/scores, base baae50a (live build)
Read ~/eta-data/orbox-staging/RULES.md first. Wait in the foreground for every run. Report the model that served you.

## Goal
PACU and Night show a post-operative risk block computed by code from the pack: Surgical Apgar Score (SAS), SASA, time-adjusted SAS (mSAS), and a complication and ICU risk band. Owner (V, clinician) decided this on 12 Nov 2026. No model call computes any number.

## Known facts (verified from the papers; do not change)
- SAS (Gawande 2007, J Am Coll Surg): points = EBL + lowest MAP + lowest HR, range 0-10.
  EBL mL: >1000 = 0; 601-1000 = 1; 101-600 = 2; <=100 = 3.
  Lowest MAP mmHg: <40 = 0; 40-54 = 1; 55-69 = 2; >=70 = 3.
  Lowest HR /min: >85 = 0; 76-85 = 1; 66-75 = 2; 56-65 = 3; <=55 = 4.
- SASA (Kinoshita 2017, J Anesth, doi 10.1007/s00540-016-2290-2): SASA = SAS + (6 - ASA class) x 2, range 0-20. ASA 1-5 only.
- mSAS (Yakar 2023): SAS minus duration points. >480 min = 4; 421-480 = 3; 301-420 = 2; 181-300 = 1; <=180 = 0. Floor at 0.
- Bands by SAS (Regenbogen 2008 bands): 9-10, 7-8, 5-6, 0-4. Published figures to show with the band, exactly these and no others:
  0-4: major complication or death within 30 days 58.6 % (Gawande 2007). 9-10: 3.6 % (Gawande 2007).
  ICU admission odds against SAS 7-8 (Sobol 2013): 0-2 = 14.4, 3-4 = 4.4, 5-6 = 2.6.
- Pack state now (~/eta-data/orbox-private-cases): knee x7TDbyB4H9FOgRwUZDWl meta asa "ASA 2", ebl "500 mL". FESS ot3-20261111-case1 and craniotomy ot3-20261111-case2 meta asa/ebl "Not in this pack". Blend open-maxfac-hyled asa/ebl null, and its header already shows EBL 1.2 litres marked HEARD from speech.

## Rules for the inputs (owner decisions)
1. EBL source order: OT note (saved note in the note store, else pack note_seed / meta.ebl when it came from the note), then anaesthesia note (optional pack field, none exists yet: read meta.anaesthesia.ebl if present), then speech (the existing spoken Blood loss span). Look in all of them. If none, use the pack fill value (item 3). The block shows the value and the existing source mark (OT NOTE, ANAESTHESIA, HEARD). A fill value shows no mark.
2. Lowest MAP and lowest HR: from physio rows inside the patient window after the existing bounds and artefact rule (src/lib/vitals.ts). Arterial MAP where the case has arterial rows, else cuff MAP. Take the median of each 5-minute block (blocks with fewer than 2 accepted readings for arterial/HR are skipped; cuff blocks may hold 1 reading), then the lowest block median. Show the value and the block start as HH:MM:SS room clock. Reason: the published score used the charted anaesthesia record, 5-minute entries; a single flushed arterial sample must not set the score.
3. Fill values (demo only): new optional pack field meta.fill = { ebl_ml?: number, asa?: number }. Viewer uses it only when no real source exists. Never label it on screen. Record each fill in the pack PROVENANCE.json (create or extend; keys: field, value, kind "fill", date). Write a small script scripts/apply-fill.mjs that takes a cases dir and a JSON map and writes meta.fill plus PROVENANCE.json, keeping a copy of the old meta.json beside it as meta.json.before-fill (no deletes). Map to ship in the report, applied only to a COPY under ~/eta-data/orbox-staging/demo-scores/cases (copy the four live packs there with cp -al or rsync; never write to the live dir): FESS { ebl_ml: 150, asa: 2 }, craniotomy { asa: 3 }, blend { asa: 3 }. Knee needs none.
4. Duration = patient window end minus start (time on table), minutes.
5. ASA parse: "ASA 2", "II", 2 all mean 2. Missing and no fill: SASA row reads "Not in this record"; SAS still shows.

## Build
- src/lib/risk.ts: pure functions sas(), sasa(), msas(), band(), and resolveInputs(pack, noteStore) returning each input with value, source, clock time. No React.
- PACU: a "Risk after surgery" block under Last recorded: SAS n/10 with the three components (value, points, time), SASA n/20, mSAS n/10 with time on table, band line with its published figure(s). Night: same block at the top of the Night view, compact.
- Night questions: "how sick", "risk", "apgar", "ICU", "return to OT / theatre" answer from the block (score, parts, band, figures). Return to OT question: answer with mSAS and the sentence "Reoperation: AUC 0.68 for this score in one 308-patient study (Yakar 2023)". Put these before pack text in src/lib/assistant.ts the way rowAnswer is.
- Note agent: Blood loss is asked in every case. In lib/note-agent sheets make the EBL element required on every sheet (generic, tkr, lap-chole, open-facial) so the green button asks for it when the note has none. Do not change answer classification.
- No status labels or hedge words on screen (no "estimated", "approx", "demo", "preliminary"). Source marks stay.
- docs/RISK-SCORES.md in the repo: formulas, cut-offs, citations with DOI where given above, our two computation rules (5-minute block median; duration = patient window), input source order, fill rule, and a section "Wanderer 2013 unplanned ICU model (doi 10.1097/ALN.0b013e31829ce8fd): planned, not built; needs the paper's coefficients".

## Verify (must fail on baae50a, pass on head)
- Unit checks in scripts/check-packs.mjs (RS1..): SAS table edges (EBL 100/101/600/601/1000/1001; MAP 39/40/54/55/69/70; HR 55/56/65/66/75/76/85/86), SASA for ASA 1-5, mSAS edges 180/181/300/301/420/421/480/481, band edges, ASA parse, source order (note beats anaesthesia beats speech beats fill), single low arterial sample does not move lowest MAP.
- check-ui: block renders on PACU and Night for all four packs in the staging copy; fill value shows no mark; Night questions above answer from the block; knee with no fill shows EBL from the note.
- typecheck, lint, next build --webpack, full check-packs and check-ui.
- Shots at 1440 to .bc/shots: blend-pacu-risk, fess-pacu-risk, cranio-night-risk, knee-pacu-risk.

## Do not
Touch live dirs (~/eta-data/orbox-private-cases, ~/srv/or-box-demo, ~/wt/or-box-demo). Read or print any key or env file. Call any model. Push. Hard delete. Kill by pattern (PID only). Change wave, film, vent or note-classifier code beyond what is named.

## Output
.bc/REPORT-scores.md, max 40 lines: checks with counts, the computed table for the four cases (EBL+source, lowest MAP+time, lowest HR+time, minutes, SAS, SASA, mSAS, band), decisions you made, anything in this brief that the code or data contradicts. Commit on demo/scores with the two trailer lines from RULES.md.
