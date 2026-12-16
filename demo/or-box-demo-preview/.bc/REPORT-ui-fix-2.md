# REPORT demo-ui-fix round 2. Branch demo/ui-fix, commit 060a060 (+ report commit). Not pushed.
Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5). Nothing was denied this round.
## 1. Round 1 finished (staging copy, ORBOX_PRIVATE_CASES_DIR=~/eta-data/orbox-staging/demo-ui-fix/cases)
- check-packs: 52 PASS / 0 FAIL. check-ui: 31 PASS / 0 FAIL, 0 console errors, run on http://100.86.4.104:43711 (own server, killed).
- Wide regex on lap, track-a, role-fixture, TKR, open x 3 views x 1440/390: only hit is "draft" on lap Surgeon (note-agent.tsx, other lane, not edited).
- 24 screenshots (lap, track-a, TKR, open x 3 views x 2 widths) in .bc/shots-ui-fix/, not committed.
- New check-ui checks on old code (clone at f2d7525, same new scripts/fixtures): 12 FAIL: F10, A-Scribe, A2 (TKR Surgeon overflows), C roles, A10, B flags, B wide regex, 3a, 3b, 3c, 4, console errors. Open media check passes there (data, not code).
  Caveat: the old code cannot load role-fixture at all (its malformed device-log line throws, finding 5), so the fixture-based checks fail partly for that reason.
## 2. check-packs
F4 now `["trackA"]`; new "B open role.json" check (sections, pac, night_rail, subtitle, safety_record, event_ids resolve, field clips available). The open media GET-200 check is in check-ui (it needs a server): every field clip URL of the open pack answers 200.
## 3. Viewer findings
a. nowLine() in transcript.ts: span holding the clock, else latest line ended within 45 s, never a future line. Unit check in check-packs plus UI check 3a.
b. Packs with a transcript get the Clinical / All pane under the film controls (lap and open checked); a line seeks the shared clock, film and vitals follow.
c. Traces scaled to each vital's whole-case range, 12% padding, minimum spans (HR 20, SpO2 6, EtCO2 10, pressure 40), no clamp. EtCO2 trace (amber, data-trace=etco2) and tile; alarms shade the trace they name (EtCO2, SpO2, HR, pressure). Check: a 50-130 HR ramp draws >=60 distinct heights.
d. Chat answers and citations use mapped, capitalised labels ("Anaesthetist:"); check scans open and TKR answers for raw keys.
## 4. Room clock
derived/milestones.json parsed in read-case (missing, malformed or bad items = none/skipped; unsorted input sorted; missing label gets a default). PROCESS lane marks (amber, label on hover/title), rows in the room record list (sorted in by time), header "Procedure time" = patient on table to table empty in the t0 offset (fixture: 08:13-09:18). Fixture derived/milestones.json added.
## Bug found by the new checks and fixed
The film player's grid wrapper lacked min-w-0, so a long NOW line stretched the page to 1702 px on Surgeon at 390. Fixed (A2 now clicks long lines too).
## Decisions
- EtCO2 tile stays always visible (layout is four tiles); the trace appears only when the pack has values.
- Alarm shading maps by label words; an alarm naming no vital is not drawn on the trace.
- Milestones are only added to the room record list; pack-authored order is kept when there are none.
- Commits carry only the Sonnet 5.5 co-author line, per this round's brief.
## Not done / notes
- Screenshots not committed. The old-code run used a /tmp clone (/tmp/uifix-old, left in place) and servers on 43711-43713 are stopped by PID.
