# VERDICT fw-n4 (knob-fw 12cbe7e..2cd8fdd, N4: app nav A10 + A10b ported from t4 66c2018)
Refuter: Opus 5.5 (claude-opus-5-5). I did not build this.
I did not open the serial port, flash or commit. Scratch files are in /tmp/refute-n4 on the Yoga.

## Verdict: NO GO. One blocker, with a one-line fix.
The A10 port itself is correct. A differential fuzz shows nav.h equal to ref/nav.ts (66c2018) on 115,000 steps, once the two defects below are patched.
The blocker is older than N4. It is already in 12cbe7e, so it is most likely in the firmware V is using now.

## Blocker
B1. A store made from Offset ("2 min ago", Offset Save, or a press on Offset) sends an EMPTY body and line.
- Cause: in nav.h, `effStore(State &s, const Pending &p, ...)` is called with `m.pending`, where `m` is `s.mode`. effStore runs `s.mode = m;` (the new Result) before `e.body = p.body; e.line = p.line;`. So `p` now refers to the new mode's empty pending.
- Repro (host, golden general menu): press (Drugs), turn x2 (Fentanyl), press (Confirm), hold (Offset), turn (2 min ago), press.
  - Effect: kind=STORE, off=2, body='', line=''. The Result screen still shows "Opioid, Fentanyl 100 mcg".
  - Offset Save gives the same result.
- The same code is in 12cbe7e (nav.h lines 178-179; callers at lines 390 and 530).
- On the device: feed() queues body "" and the gateway refuses it. The knob shows "Not saved", so every back-timed entry is lost. The red Result means the loss is not silent.
- Fix: copy the pending first: `const Pending p = pin;`. With that fix, the Offset store carries the full body and line (checked).
- The golden file has no Offset store that checks the body. Add one, for example Fentanyl through Offset "2 min ago", with t_offset_min 2 and the body.

## Fix soon (not blocking)
1. Decimal doses show float noise on screen. ArduinoJson 7.4.3 keeps "0.2" as a float. fmtNum prints `%.15g`, so the Confirm value and the Result/Last line read "Glycopyrrolate 0.200000002980232 mg".
   - The body sent is still `"dose":0.2`, so the record is right.
   - This is probably older than N4. Fix: `%.7g`, or round to the precision of the options. With %.7g the differential is exact.
2. On the baked demo menu, nav still makes a STORE effect while offline. nav.ts does the same, so this is rule for rule.
   - net.h never sends a demo: entry, and adoptMenu refuses any demo menu from the gateway. On welcome with the demo menu, the knob goes to no_case.
   - But feed() still writes each demo store to the LittleFS queue. The files are never sent and never removed, and the 200 ms queue scan reads them all.
   - Fix: drop STORE effects whose caseId starts with demo: in feed(), or have nav refuse a store when menu.demo is set. Either one meets "no store effect on the demo menu" strictly.
3. An undo of a demo entry is removed locally (Q.has), so it does not reach the gateway. That is correct; it is recorded here only for completeness.

## Checked and held
- nav.h vs nav.ts 66c2018, rule for rule (differential fuzz below):
  - no_case: nothing stores, only the Case section opens, Confirm/Offset/list drops to "No active case", cancel goes back to Last, and Last cannot cancel.
  - Case-change drop: "Case changed" for 3 s, then Home on the same section.
  - case_closed: status closed, "Not sent: case closed", not cancellable.
  - The notice leaves on any input.
  - The undo window survives a case change: the Result keeps its seq and UNDO carries the entry's own seq.
- The "Saved" fix is correct: an ack ok gives result 0, "Saved", green ring, matching TS.
- Wire format vs gateway 66c2018:
  - `{"type":"menu"}` with no caseId.
  - The `menu` and `no_case` pushes are handled.
  - No `ot` is sent; the gateway takes it from the device config.
  - The ack error "case_closed" maps to nav ACK closed and the entry is removed from the queue, not retried. The gateway passes the app's 409 "case_closed" through as the error.
  - The undone error "case_closed" maps to "Not undone: case closed".
  - Queued entries keep their own caseId.
- Golden v4: ref/golden.json is byte-identical to t4 66c2018 src/lib/knob/golden.json (sha prefix 573642185b1c47f9; I regenerated it on t4, identical). golden_data.h embeds the same JSON. ref/nav.ts, menu.ts and types.ts match 66c2018 byte for byte.

## Counts (by me, on the Yoga)
- tools/host/run.sh: knob 11/11, touch 13/13, extra rules 29/29, swipe fuzz 500 sequences with 0 violations. GOLDEN ALL PASS.
- Differential fuzz: gen.mjs runs ref/nav.ts under node 24. diff.cpp replays every step through nav.h and compares the effect (kind, caseId, seq, offset, line, body), mode, sec, noCase, done statuses and the whole screen.
  - Menus: demo general and regional, plus real case-a/case-b clones (case change). Inputs include no_case, acks with case_closed, and undo acks.
  - As committed: 400 sequences, 189 mismatching. 139 are B1 (empty body/line); the rest are fmtNum noise.
  - With both one-line patches (in a /tmp copy only): 2,300 sequences, 115,000 steps, 0 mismatches.
