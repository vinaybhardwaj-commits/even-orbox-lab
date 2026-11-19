# REPORT otnote (16 Nov 2026). Branch demo/otnote, base 008d4ba. Not pushed, nothing deployed, no live or preview unit touched.

Served by: Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`). The Steps lines of the AI drafts were written by the pool model `sonnet` (the one the summary uses).
Trailer: the brief asks for `Claude Fable 5.2`. I am Sonnet 5.5, so the commits say `Co-Authored-By: Claude Sonnet 5.5`. Change it if you want the other line.

## What was built
- `src/lib/op-note/`: `operativeNoteFor(pack, stores)` (compose.ts) is the one source for the card and for the chat. hard.ts (fields code fills), guard.ts, request.ts, inputs.ts (the model's inputs), server.ts (reads the Surgeon note store and `derived/ai-op-note.json`).
- Card `src/components/case-history/op-note-card.tsx`. Under the film on film packs, first block on the others. Amber left band, tinted ground and the line "AI draft · not written or signed by the surgeon" only in the AI state. 12 lines, then "Show whole note".
- Route: `GET /api/note-agent?opnote=1&caseId=…` (`&ai=1` is `?note=ai`). No other route behaviour changed.
- `scripts/build-ai-opnote.mjs <packDir>`: refuses a live private pack. Model replies cached in /tmp/opnote-cache.

## The six cases
| case | note source in the pack | state shown | AI draft file |
|---|---|---|---|
| track-a | none (monitor export, no record) | AI | steps none; film 0, heard 0, clock 0, booking 1, record 4, monitor 2 |
| sim-lap-chole | none in `meta`; only derived text (family summary, role.json) | AI | steps by model 10; film 4, heard 6, booking 2, record 6, monitor 2; 541 claims left out (rejected) |
| open-maxfac-hyled | `meta.record.ot_note` (no author, no time) | signed ("Signed · Hospital OT note") | steps by model 10; film 10, clock 2, booking 2, record 7, monitor 1; 145 left out |
| ot3-…-case1 | `ot_note` (surgeon, time) | signed | steps by model 7, all heard; clock 2, booking 2; 0 left out |
| ot3-…-case2 | `ot_note` (surgeon, time) | signed | steps by model 4, all heard; clock 2, booking 2, record 3, monitor 1 |
| x7TD… | `ot_note` (no author, no time) | signed | steps by model 6, all heard; clock 2, booking 2, record 3 |
Each of the four private cases also shows the AI state with `?note=ai`. The two public packs hold no hospital note text in `meta.record`, so they have no state 2.
AI files are in the staging packs and the two public packs (`derived/ai-op-note.json`). The staging ones are outside git. None in a live pack.
Film inputs: claims of `film-claims.json` when the file exists (lap, open-facial), else captions. Claims of another source than the film caption (8 decoys per pack) are never read. Left out = verdict reject.

## Decisions
1. Hospital OT note in the record = state "signed", author and time as it carries them. No time held (2 packs): the line has no time. Author missing: "Hospital OT note".
2. Times are the room clock and blood loss, red cells and fluids come from `handoverFacts` and `givenAt` in every state, also over a signed note. The surgeon's blood-loss and time lines are not drawn.
3. In the AI draft, a figure the facts take from the hospital note (blood loss, red cells) carries RECORD, not OT NOTE: the draft is not made from the note. Interventions with source `record` are not used for drugs and events.
4. Guard (guard.ts): the model names an input for each line and code gives the line its time and source. Refused whole: no valid ref (no time), number or drug name not in that input, advice or order, talk of missing data, empty. Then the caption lines themselves stand. Every real call passed the guard (`steps_by: model`).
5. `request.ts` takes step inputs only. The check plants a marker in every note field, the note seed and the family summary and finds none in the request or in the draft.
6. Steps are the only model text. Findings, closure, specimen, counts and orders have no source in an AI draft: one last line "Not recorded: …".

## N6: nothing twice
- Post-operative orders: only in the opened note. A line equal to an order under "Do at this check-in" is one pointer line ("Written under Do at this check-in").
- Time line rows hidden when the card says them: the Hospital OT note row and the operation row (when the card is the hospital note), Blood loss, Red cells given, Drain (when the card holds them), and any row equal word for word to a card line (lap and Track A: Operation).
- Left as is: the sentence "What was done" in the summary names the operation (our own sentence, not a line of the note). The row "Hospital OT note, post-operative orders" in the time line was already there beside "Do at this check-in".

## Checks (HISTORY_STUB=1 node scripts/check-history.mjs)
- Whole run: 949 passed, 22 failed. The same 22 fail on the base 008d4ba (stand-in model answer checks R39, G3, R43, R66, R78; identical list, diffed). No new failure.
- New ON checks, 118 passed with 0 failed when run alone (`HISTORY_ONLY=opnote`): one card and the state per case, AI band and line only in AI state, sections in sheet order, source marks, time links (film) or plain (no film), card position, guard (one test per reason, plus the pass and the fallback), no note text in the request, builder refuses a live pack, signed/draft/opened/forced states, fold at 12 and "Show whole note", layout at 1204x760 and 1600x1000 on six cases (no overlap, no cut text, no sideways scroll, film on, other sections present), nothing twice, chat sources, case-end figures (47.4 %, 40.5 %, 7/15/5 and 1.2 %, 8/16 and 4.0 %, aged 10, Track A none).
- `tsc --noEmit` clean. `next build --webpack` clean.

## Not done or open
- A note signed on the simulated lap case is kept per visitor session, so the Case history of lap cannot see it and stays AI. Recorded cases are keyed by case and work.
- A live private pack has no AI file: `?note=ai` there shows the code fields and "Steps" in the not-recorded line.
- The chat check ran with the stand-in model only. No real-model question was asked of the note.
- Track A: the Procedure line reads "Physio-only monitor export" (the pack's own booking text).
- Clock: "Patient on the table" of open-maxfac reads 17:57 (the pack's table-on mark), earlier than the hospital note's 18:15. The room clock wins by the standing rule.

## Spend
5 pool calls (2 for the first two film packs, 3 more, rest cached): about 10.5k tokens in, 3.5k out. Under USD 0.20, limit USD 10.

## Shots (`.bc/shots-otnote/`, not committed: real names show)
lap-ai, openfacial-signed, openfacial-ai, craniotomy-signed, craniotomy-ai, tracka-ai, knee-signed, each at 1204x760 and 1600x1000.

## Changes after the orchestrator's look (W-a to W-d)
- W-a: the AI draft has two sections instead of Steps. "Steps seen on film" holds FILM lines only and is drawn only when the pack has film lines. "Said in the room" holds HEARD lines, 4 at most, lines about the operation or the patient first (word list in compose.ts), in time order. No film line: "operative steps" is in Not recorded. Open facial and lap show film steps; the other four show room lines only. The model still picks which room lines it reads, so some chatter remains when the model chose it.
- W-b: a team line needs real names and then lists only the named people. Roles alone: no line, "team" in Not recorded (lap, Track A; open facial shows none either).
- W-c: signed and draft states are the surgeon's lines only, each OT NOTE for the hospital note (a store line keeps its stored mark). No booking, monitor, record or room-clock line is added and none replaced. For the hospital note, its own time ("Operation from 18:40 to 21:25"), blood loss and blood given are now lines of the note (they were left out before).
- W-d: a signed or draft note hides no time-line row. The orders rule stays. Hiding stays for the AI draft only (it is composed from the record).
- Checks: W-a (film only, room 4 at most and ordered, no film = Not recorded), W-b (roles only, with a name), W-c (every signed line is OT NOTE on the page; signed and draft hold no booking, monitor, room-clock, record or film line), W-d (the OT note row stays in the time line). ON7 compares the time line for the AI state only; the order rule for all. The film time link is required in the AI state only: a surgeon's note has no timed line.
- Run: HISTORY_ONLY=opnote 133 passed, 0 failed. Whole run 969 passed, 22 failed, the same 22 as the base. tsc and build clean.
- Shots: 1204x760, `.bc/shots-otnote/`: tracka-ai, lap-ai, and signed and AI for open facial, FESS, craniotomy, knee. Older 1600 shots removed.

## Round 3
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`); the Steps lines by the pool model `sonnet`.
- W1: request.ts asks for a `kind` on each room sentence (order, plan, question, report, done); guard.ts draws "Ordered: / Planned: / Asked: / Reported: " and writes only `done` as an act, refuses `done` on a sentence with an order or plan cue, refuses a past-tense order or plan, keeps the unit of an ordered dose. `isLooping` (guard.ts) drops looping segments in inputs.ts. Builder tries up to 3 times, naming the refusal reason. Fixtures by case id and time in `scripts/fixtures/opnote-checks.mjs` (ROOM_FIXTURES): lap 40:20 Planned; FESS 3:04 Ordered, 1:22:17 Planned or unused; craniotomy 3:04 Ordered, 2:46:49 unused.
- W2: compose.ts `fromRecord`: raw note (`record.raw.ot_note.note`, read by server.ts because the browser pack has no raw) line by line as written; else the fields in the form's order with the form's labels (fixed map FORM), values as they stand. No calm, no composed sentence. The two ISO times read "11 Nov 2026 18:15" (rule R75: no ISO stamp on screen). Lines equal to an order under "Do at this check-in" are the pointer line (card, op-note-card.tsx).
- W3: hard.ts `withoutNote` removes the note, its raw text, record fields whose source is the OT note, the seed lines from it, and meta.ebl/drain when a note exists; the facts functions then fall to the next source. Lines carry their true mark (HEARD, PAC, RECORD); no value from another source: line left out and named in Not recorded (blood loss, red cells). Lap now has no blood loss line (its figure is the pack's note-sourced one). Check plants markers in record.drain, ebl, rbc.
- W4: hard.ts: PAC plan, airway assessment and ASA are one PAC line; each heard or logged airway event, technique, position, lines, and drugs per source are their own lines. New mark PAC.
- W5: lines carry `refs` (pac-main, pac-airway, lines, ev-<id>, ebl, rbc, drain, operation); case-history-surface.tsx hides rows by id in the AI state only. Word-equality rule removed. Signed and draft hide nothing.
- W6: guard.ts extractive: numbers keep their unit; no spelled number; every word of 4 letters or more outside a fixed list is in the input (simple stem); side words included. Eight crafted lines (unit swap, spelled number, brand name, class word, soft advice, passive order, added diagnosis, added side) are refuse fixtures; I wrote them, not the reviewer's.
- W7: compose.ts: "Signed · <name> · <time>" only with a signer or a final status with a time; else "Hospital OT note". Ranking left as it is in the code (our signed note first, then the hospital's, then our draft, then AI): the brief says "stays" but lists the hospital first; tell me if the hospital note must rank first.
- W8: no team name: section "Anaesthesia", "team" in Not recorded. PeskaVLP verdicts are not read (inputs.ts). Chat chip removed. Track A: no Procedure line, "procedure" in Not recorded.
- Checks: HISTORY_ONLY=opnote 173 passed, 0 failed. Whole run 1009 passed, 22 failed = the same 22 as the base. build and tsc clean. AI files rebuilt for the 4 staging and 2 public packs (6 calls, about 16k in, 7k out).
- Shots: `.bc/shots-otnote/r3-*` (1204x760, six cases, both states); older ones in `old/`. Not committed.
- Open: FESS and craniotomy orders typed inside the raw note are pointer lines when equal to a check-in order. Room lines are what the model read (chatter remains where the model chose it). Lap blood loss now in Not recorded.

## Round 4
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- R4-1 (compose.ts `fromRecord`): every hospital note is drawn field by field, the form's label above the value as written. Raw text held (FESS, craniotomy): each raw line goes under the field whose value holds it, in the raw order; skin preparation and draping come from the raw fields (labels fixed in RAW_EXTRA); a raw line that fits no field is under "Other lines in the note". No bare "OT Time", no empty numbered item; the record's two machine times stand where "OT Time" is, as "11 Nov 2026 18:40". Structured only (open facial, knee): the FORM order, as before.
- Fold counts lines only, labels are headings. Pointer rule for orders kept (postop field only).
- R4-2 (guard.ts, request.ts, compose.ts): lead words "Order: / Plan: / Question: / Report: "; new kind `to_patient` is dropped; the 4 room lines are picked by code on their words (drug or dose, blood or fluid, airway device, side or site, count, specimen, complication, then the rest). AI files rebuilt (5 calls, about 14k in, 5k out).
- Checks: HISTORY_ONLY=opnote 185 passed, 0 failed (labels, no bare line, every raw line or value on the card, new leads, to_patient, the 4-line choice). Whole run 1021 passed, 22 failed = the same 22 as the base. build and tsc clean.
- Shots: `.bc/shots-otnote/r4-*` (r3 moved to old/), not committed. Open: a raw line that is only a form label other than "OT Time" is treated as a label, not a line.

## Round 5
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- W9 (compose.ts `fromRecord`): placement from the structured fields only, in the form's order; each field's own lines under its label; a raw line is covered by an equal field line (one each); uncovered raw lines go under Skin preparation / Draping or "Other lines in the note". Substring rule gone. Checks: craniotomy steps under Steps; FESS 3 and 4 lines; all 4 cases field by field and raw line counts.
- W10: "Signed" only with a signer field in the record (none in these packs); else "Hospital OT note · <time>" (with "final" when the status says so).
- W11: no time-line row hidden in any state (surface code removed). Check: same rows and text in default and ?note=ai on all 6 cases. I did not run the base 008d4ba beside it; equal across states plus the signed rows matching base in round 3.
- W12 (hard.ts `heardDrugLines`, compose.ts): "Drugs" holds logged items only; a heard drug is "Report: name dose" at the time of the speech, first in the room choice.
- W13 (guard.ts `strictFault`): negations and hedges counted, hedge before a number kept, short words checked, word order as a subsequence, "to be" only for order or plan. Five bad lines (my wording of the reviewer's kinds) are refuse fixtures.
- W14 (op-note-card.tsx `noteBlocks`): a field is never cut; hospital note folds as Procedure, Steps (6 lines then "… more in the whole note"), then fields in form order while they fit in 12 lines.
- W15: heard "oxygen by mask" not drawn; a room line that a code line already states is dropped; request asks up to 10 film and up to 6 room lines (open facial now has "Said in the room"). AI files rebuilt (6 calls, 17k in, 7k out).
- Checks: HISTORY_ONLY=opnote 222 passed, 0 failed. Whole run 1058 passed, 22 failed = the same 22 as the base. build and tsc clean. Shots `r5-*` incl. opened craniotomy and FESS notes (card only); r4 in old/. Not committed.

## Round 6
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- Switch: op-note-card.tsx (`useOperativeNotes` reads both versions, the card draws "Doctor's note | AI draft" between the title and the state line); case-history-surface.tsx holds the choice per case (another case = doctor's note), `?note=ai` opens the AI draft once at page load, `replaceState` follows the switch. Absent on lap and Track A.
- Chat and fold follow the version in view; the card is keyed on its state so the fold resets; the film is not touched (same node, same scroll: checked).
- Hospital note: "OT time" is one label, "<from> to <to>" (compose.ts). "Show whole note" only when something other than order pointers is behind the fold.
- Checks: R6 in opnote-checks.mjs (switch on the 4 cases, absent on 2; click, amber, AI line, HEARD blood loss on craniotomy; return with the same text and 1800ML; query; same film node; other case resets; no page error). HISTORY_ONLY=opnote 252 passed, 0 failed. Whole run 1088 passed, 22 failed = the same 22 as the base. build and tsc clean. ON2 now ignores the switch's own "AI draft" label.
- Shots `r6-*` (open facial doctor and AI, craniotomy both, lap); r5 in old/. Not committed.

## Round 7
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- Rank: risk.ts `hospitalNoteHeld` + `rankedSaved` (new, above `savedEbl`); `resolveInputs` uses `rankedSaved` (blood loss for the summary, time line, Handover, score block, header tile); wanderer.ts `statementUnits` too (red cells, central line statements). `SavedNote` has `signed`; or-box.tsx `useSavedNote` and handover-surface.tsx pass `state.signed`. Unsigned draft ranks below the hospital note; signed ranks above; with no hospital note a draft counts. The Surgeon note view is untouched. AI draft ignores our note (hard.ts passes `saved: null`).
- Callers reaching the resolver (not edited): `riskFor`, `inputsAt` (asof.ts, facts.ts, given.ts `bloodFactsAt`), `wandererFor`, `savedEbl` users in assistant.ts, case-history facts.ts.
- W16 guard.ts: a negation of the input must be held as often (no, not, never, without, nil); fixture added. W17 compose.ts: a bare number in the mL field reads "Blood loss (mL)".
- Checks: `rankChecks` in opnote-checks.mjs: own servers and note-store fixtures (unsigned draft, signed draft, unsigned draft on a pack copy with no hospital note): summary, time line row and Handover say 1800 and "Hospital OT note", then 1200 and "Surgeon note", then 1200. The logged intervention rows ("Estimated blood loss, 1800 mL") keep the record's own figure: they are the interventions file, not the resolver.
- Results: HISTORY_ONLY=opnote 264 passed, 0 failed. Whole run 1100 passed, 22 failed = the same 22 as the base. Figures unchanged (ON9 passes). check-handover.mjs: 186 failures on the base 008d4ba and 186 on this branch, same lines (only the drag timing differs). build and tsc clean.

## Round 8
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- W20: risk.ts `resolveInputs` (via `savedAs`): a figure of our signed note is "surgeon_note" whatever its line origin; unsigned keeps the line's origin. rankChecks fixture is now a heard line accepted (source "heard").
- W21: not a card remount: the click in the check scrolled the button into view (Playwright). Card no longer keyed (op-note-card.tsx effect closes the fold); address update moved to an effect (case-history-surface.tsx). The check clicks in the page at scrollY 400 and the scroll holds.
- W22: case-history-surface.tsx effect on the case id removes note=ai from the address.
- W23: guard.ts `negations`: n't, none, neither, nor, absent, negative, non, free of, no longer, plus no/not/never/without/nil; line holds each kind no more than the input and as many in total. 4 refuse and 2 pass fixtures.
- W24: risk.ts `rankFact` (one order: signed, hospital, draft, other) used per fact in `resolveInputs` (blood loss); wanderer.ts `statementUnits` orders sentences by that rank, so a note that does not state a fact does not block a lower one.
- W25: wanderer.ts `rankedBlood` (red cells; used by given.ts, handover/facts.ts, wanderer ICU input) and risk.ts `rankedDrain` (case-history/facts.ts): our signed note above the hospital record.
- W26: note-agent.ts `signedAt` (set in route.ts at signing, kept by note-agent-store.ts); compose.ts shows it in IST ("17 Nov 2026 14:05"); a note with only a clock time reads "Signed".
- Checks: rankChecks has 5 scenes (draft red cells with a hospital note that states none; signed note with red cells and drain). HISTORY_ONLY=opnote 278 passed, 0 failed. Whole run 1114 passed, 22 failed = the same 22 as the base; scores unchanged (ON9). build and tsc clean.

## Round 9
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- W28: risk.ts `savedDrain` takes only lines that state a drain (drain, romovac, redivac, corrugated, "no drain"); a packing line never. Fixture: signed blend note with a packing line keeps "No drain".
- W29: wanderer.ts `rankedBlood`: the hospital note's `blood_given === false` is a zero-unit statement that a lower source (draft, speech) cannot outrank; with nothing lower, nothing is drawn (empty store unchanged). FESS draft of 1 unit, unsigned: no 1 unit; signed: 1 unit.
- W30: wanderer.ts `statementUnits`: "Surgeon note" only for a signed note; an unsigned draft sentence keeps heard or ot_note, typed words stay surgeon_note (the Unit type has no film origin).
- W31: guard.ts `negations`: curly apostrophe, nothing, nobody, nowhere; fixtures.
- W32: extras.ts `editLine` sets source "surgeon" when the text changes; new `NoteSeedSource` value; mark "Surgeon" in note-source-mark.tsx, SURGEON on the card (compose.ts, op-note-card.tsx). Untouched lines keep their origin.
- Checks: rankChecks drives the Surgeon note view's own requests (open, set, edit, sign) on pack copies for W28, W29 (both) and W32 (the review's fixtures in kind, not line for line: C and E need heard lines accepted in the UI, which I cover with the file-store scenes). Empty store: time line rows and Handover text at case end equal cc15eb9 on all six cases (own run, two servers). HISTORY_ONLY=opnote 284 passed, 0 failed. Whole run 1120 passed, 22 failed = the same 22 as the base. build and tsc clean.

## Round 10
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- W34: risk.ts `lineOrigin` (new; used by `resolveInputs`/savedAs and wanderer.ts `statementUnits`/originOf): "Surgeon note" only when signed; an unsigned line keeps heard, film, monitor or OT note; typed or edited reads new source `surgeon_draft`, "Surgeon draft, not signed" (SOURCE_NAME).
- W35: wanderer.ts `SLOTS` + `readable` in `givenDrug`, `givenBlood`, `labsSent`, `centralLineStated`: note and seed lines read only from the slots that can state that fact (blood: blood_given, transfusion, blood_loss, steps, complications; drugs, lines: narrative slots; labs: narrative and blood slots); `SPECIMEN` words refuse a pathology line as a lab. Unsigned draft stays rank (c).
- W36: risk.ts `rankedDrain` drops a leading "Drain:" (signed, hospital, draft).
- W37: wanderer.ts `rankedBlood`: signed note's blood_given or transfusion line "no blood given" (`NO_BLOOD`) is 0 units above the hospital record; a positive signed statement wins.
- W38: no change.
- Checks: rankChecks adds W34 (2), W35 (1), W36 (1), W37 (4), built through the Surgeon note view's requests on pack copies. HISTORY_ONLY=opnote 292 passed, 0 failed. Whole HISTORY_STUB run 1128 passed, 22 failed = the same 22 as ea85939 (figures checks ON9 pass). build --webpack and tsc clean. check-packs RS7, RR1, R28-1 already fail on ea85939 (unsigned-draft rank of round 7; `noteEbl` missing); not touched.


## Round 11
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- W39: wanderer.ts `readable` (was `SLOTS` per kind): every slot is read for all four kinds except the list slots specimens, implants/implant, drains/drain (`LISTED_SLOTS`); `SPECIMEN` no longer holds "culture" after "blood", so "blood culture sent" outside specimens is a lab. W40 unchanged.
- Slot probe (scripts/probe-slots.mjs, 58 slot ids of the 4 sheets plus added ones, a signed line each of red cells, pressor, central line, lab): 53 read all 4; specimens, implants, implant, drains, drain (the 3 refused slots) read 0 of 4. Was 5, 15, 15, 18 slots reading red cells, pressor, line, lab on 12c5762.
- W41: risk.ts `lineOrigin` (+ `from` on `SavedNote` lines, new source "draft", SOURCE_NAME "Draft"): "Surgeon draft, not signed" only for source surgeon, or typed words (source none or absent, no `from`); a seed or placed proposal line (`from` s/u) reads "Draft"; heard, film, monitor, OT note keep theirs. Not touched: the speech reader `saidBloodLoss` (extras.ts) still names a no-cite seed figure "Heard in the room" when no note is saved (latent, not a lineOrigin path).
- Stale checks: check-packs RS7, RR1, R28-1 rewritten to the current order (signed note, hospital note, unsigned draft, rest); R28-1 uses resolveInputs instead of noteEbl. No other check changed.
- Classify, whole HISTORY_STUB=1 run (22): 22 stale, 0 real. R39 x2, G3 x2, R43 x6, R66 x9, R78 x3 assert what a reading model answers; the stand-in model "is no reader" (check-history.mjs header). Same run with no model (default mode): 1073 passed, 0 failed.
- Classify, check-handover (186): 186 stale, 0 real; all are "open-maxfac-hyled ... film shows 21:02, later than the cursor" from the old "nothing later than the cursor" rule (W, E); the film panel empty state "First picture at 21:02" (commit 2f1cf8e, film panel) names a clock the rule reads as later. Other lines of that log are info (F, V, S, drag), not failures.
- Checks: rankChecks adds W39 (2 slot probe, 1 lab/specimen unit, 8 scenes: 4 cases x narrative slot read, specimens/implants/drains not read) and W41 (2 unit, 1 scene: heard seed item without a cite reads Draft). Scenes drive the Surgeon note view's requests on /tmp pack copies.
- Results: HISTORY_ONLY=opnote 306 passed, 0 failed (292 before). Whole HISTORY_STUB=1 1142 passed, 22 failed = the same 22 ids (ON9 figures pass: craniotomy 4, 10, 3, 47.4 %; blend 4, 10, 3, 40.5 %; knee 7, 15, 5, 1.2 %; lap 8, 16, 4.0 %; FESS aged 10; Track A none). check-packs (staging) 219 passed, 0 failed (RS7, RR1, R28-1 pass). `next build --webpack` and `tsc --noEmit` clean.

## Round 12
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- W42: wanderer.ts `readable` (new `PLAN_SLOTS`, `HISTORY_SLOTS`, `isOrder`): plan, order and history slots are refused for all 4 kinds; in the other slots a line that opens with an order verb (transfuse, give, send, check, start, continue, monitor, repeat, keep, plan, to be) and has no done form is no statement. Rounds 10 and 11 negation, question, "if", "tomorrow", "kept ready" blocks unchanged.
- Refused slots (read from the 4 sheets): plan/orders postop_plan (generic, facial, knee), postop (lap), post_op_orders (form key); history pre_op_diagnosis, indication_side, indication_wound, diagnosis (lap, pre-operative) and history, indication. They state what is to be done or what was before, never what was done in theatre. postop_diagnosis stays read (an after-surgery finding).
- Slot probe (58 ids, one signed line of each kind): 47 read all 4; 11 read none (5 list slots, 6 plan and history: pre_op_diagnosis, postop_plan, diagnosis, postop, indication_wound, indication_side). Verdict lines: in plan or history slots none reads (unit and knee, blend, craniotomy scenes: no 3 units, no pressor, ICU chance holds 1.2, 40.5, 47.4 %); the same facts as done acts in a narrative slot are read (3 units, ICU leaves the base); "Transfuse 1 unit, given at 10:15" is read.
- W43: extras.ts `editLine` replaces `value` with the figure of the new text, or drops it; risk.ts `savedEbl` reads text first (value only for a line not edited). Blend heard line edited to 750 mL: unsigned "750 mL (Surgeon draft, not signed)", signed "750 mL (Surgeon note)", Case history and Handover; an old note with value 1200 and text 750 reads 750.
- W44: wanderer.ts `LAB` gains (blood) culture(s); `SPECIMEN` loses its culture clause (pathology words still refuse). Unit fails without the culture words (no ABG in the line).
- Checks: rankChecks adds W42 (1 slot probe, 6 unit, 6 scenes), W43 (1 unit, 8 scenes), W44 (2 unit); W39 scenes now use a narrative slot (complications) instead of postop_plan. Lap `postop` is covered by the unit and probe, not by a view scene (lap is a public pack).
- Results: HISTORY_ONLY=opnote 327 passed, 0 failed (306 before). Whole HISTORY_STUB=1 1165 passed, 22 failed, all stand-in ids (R39, G3, R43, R66, R78), same as 12c5762. check-packs (staging) all passed. `next build --webpack`, `tsc --noEmit` clean. Scores unchanged on the six cases (ON9).

## Round 13
Served by Claude Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`).
- W44: wanderer.ts `LAB` and `labsSent`: a culture is a lab only as a blood culture ("blood culture(s)", "blood sent for culture"); `SPECIMEN` now holds culture, Gram, sensitivity, swab, pus, so pus, tissue, swab, wound, fluid, urine or bone sent for culture sets nothing in any slot. Bare "Culture sent." reads nothing.
- W45: wanderer.ts `readable` (new `isOrderText`, `actDone`, `DONE_OF`; `isOrder`, `ORDER_OPEN`, `DONE_FORM` removed): a note or seed sentence sets a fact only when the act's own done verb (blood: transfused/given/received/started/running/infused; drug: started/running/infused/given; line: inserted/placed/cannulated; lab: sent/drawn/done/checked or a result figure) is in the same clause as the drug, blood, line or lab, and the line has no bare order verb, advise/kindly/please, to + verb, needs/requires, consent, plan, will, should, if, when, once, after, pending, awaited or a "Post-op:", "ICU:", "Ward:", "Advice:", "Orders:" lead. An order that also says "given at 10:15" is now unread (prefer missing). Speech and the anaesthesia note are read as before.
- W46: wanderer.ts `PRE_OPERATIVE`, `beforeOperation`, `operationDay` (unit field `before`): casualty, ER, emergency, ward, admission, pre-op, before surgery, yesterday, last night, outside, referring hospital, and a date other than the operation day set nothing.
- Line probe: scripts/probe-lines.mjs, 118 lines x 3 slots (steps, findings, complications) = 354 reads, 354 match, exit 1 on any mismatch (also run inside rankChecks). Slot probe unchanged: 47 of 58 read all 4.
- Checks: rankChecks adds the line table (1), 5 knee scenes (the five lines of the brief: no given row, ICU 1.2 %) and 1 true-lines scene (2 units, ICU leaves 1.2 %); two W42/W44 checks rewritten to the new rule. HISTORY_ONLY=opnote 334 passed, 0 failed (329 before). check-packs (staging) 219 passed, all checks passed. `next build --webpack` and `tsc --noEmit` clean.
- Whole HISTORY_STUB=1: 1172 passed, 22 failed, the same stand-in ids (G3 2, R39 2, R43 6, R66 9, R78 3); ON9 figures pass (craniotomy 4, 10, 3, 47.4 %; blend 4, 10, 3, 40.5 %; knee 7, 15, 5, 1.2 %; lap 8, 16, 4.0 %; FESS aged 10; Track A none).
