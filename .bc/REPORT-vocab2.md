# REPORT vocab2: drug list from EHRC's theatre billing (branch demo/vocab2, from d665a4d)

## What changed
- src/lib/anaes-record/vocab.ts: `DRUGS` (79 generics: name, class, usual dose and unit, route, `uses`, brand `aliases`); `DRUG_PRESETS` and `drugClass` are derived from it. Every old name keeps its old class (paracetamol, midazolam, dexmedetomidine stay `other`), so old records read the same. New classes in ENTRIES.drug (analgesic ... volatile). New fluid entry `irrigation`. Units `mcg_min`, `percent`.
- Trays by technique (`TRAY_PRESETS` general / spinal / block, `trayKeyOf`): general or "combined" -> general; spinal or epidural (CSE) -> spinal; nerve block, local, sedation -> block; none confirmed -> general. Set-up buttons: General / Spinal / Block or local presets.
- `INFUSIONS` (dexmedetomidine, propofol, noradrenaline, adrenaline, nitroglycerin, esmolol, with rates) in an "Infusions" row (the tray's own dexmedetomidine stays in Drugs). `GASES` (sevoflurane, isoflurane: on, % change 0.5-3, off) in a new "Gases" row; stored as group drug, class volatile, unit percent, modes as infusions.
- Fluids: DNS, plasmalyte, normal saline 100 mL chips; glycine 1.5 % irrigation 3000 mL chip (entry `irrigation`). interventions.ts: `irrigation_ml` in totals (not in crystalloid), unit words % and mcg/min. given.ts: own "Irrigation" row.
- "+ Drug": search by generic or brand (`drugSearch`, `genericOf`); a hit fills the usual dose and unit; an exact brand typed in full resolves to the generic. Heard-line matching takes the longest name.
- Endpoint src/app/api/anaes-record/vocab/route.ts: GET returns `vocabulary()` (drugs, classes, routes, trays, tray_by_technique, infusions, gases, fluids, events, positions, problems, techniques, units, labels) and `version` (hash of the content). Same module as the page.

## Verify
1. tsc clean; eslint clean on changed files; `next build --webpack` ok. check-interventions: all pass. check-packs: 4 FAIL, the same 4 as d665a4d (FAIL lines diff empty). check-history: 969 passed, 30 failed (no model), identical to d665a4d.
2. Headless (puppeteer, my server 127.0.0.1:43190):
   - facial: general tray (17 items, "Presets. Check each dose."). Knee, Set-up spinal+epidural confirmed: spinal tray (10 items). Cranio, Set-up "nerve block" confirmed: block tray (8 items). Set-up done through the UI.
   - Facial: tray drug given; noradrenaline start 0.1 / rate 0.2 / stop; propofol 75 mcg/kg/min start/stop; sevoflurane 2 % on, 1.5 %, off; ringer 500 mL; glycine irrigation 3000 mL. All in the entry list and Last items ("Vasopressor, Noradrenaline 0.1 mcg/kg/min started", "Volatile, Sevoflurane 2 % started", "Irrigation, glycine 1.5 % irrigation 3000 mL") and they survive a reload.
   - Knee: Given shows Crystalloid 500 mL and Irrigation 3000 mL as separate rows; irrigation is not in the crystalloid.
   - "+ Drug": "neorof" -> Propofol, "sugarev" -> Sugammadex, "anawin heavy" -> Bupivacaine heavy, "emeset" -> Ondansetron; the hit fills dose and unit.
   - Old record: written by a server built from d665a4d (old names, an infusion, a tray card). The new build shows the same tray chips, the same 4 entries and the same Given text (script compare, no page errors).
3. GET /api/anaes-record/vocab: valid JSON, 79 drugs, version 0e30e2f9b3784b on two calls and after a rebuild.
4. Shots in .bc/scratch/vocab2/shots (facial, knee, cranio, lap; `-during-1440` default dock, `-tall-1440` dock 75 %, `-390` phone, `-gases` / `-inout` phone). No overlap or clipping seen. At the default dock (34 %) the new Infusions and Gases rows push "In and out" below the fold; the dock scrolls and is draggable.

## Not done, or for you to rule
- Brand `termin` is in the brief's examples but I could not tell its generic: not added. Other aliases are well-known brands (`tazowin` -> piperacillin-tazobactam, `lox` -> lignocaine). Please check the aliases and the rough usual doses (acetylcysteine, potassium chloride, mannitol, methylene blue, adrenaline bolus).
- Strength (0.75 %, 2 %) is not stored: a local anaesthetic is named by generic with the dose in mg (ropivacaine 150 mg = 0.75 % 20 mL).
- Irrigation "out" has no entry; the Urine row is the only out.
- Record off: nothing outside the record dock and Given changed.
- The reference worktree ~/wt/demo-vocab2-ref (d665a4d) is still there; remove it with `git worktree remove`.
- Servers 43190 and 43191 stopped.
- Item 6 (endpoint) is in the same commit as the rest: the vocabulary module and the route were written together.

Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5)
