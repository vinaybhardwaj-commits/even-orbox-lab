# VERDICT K1 cursor (7224d35 vs ff256e3) - NO GO
Refuter: claude-opus-5-5. Read-only on the builder's tree; my experiments in /tmp/oref-k1 on the Yoga.

## What I ran
- tools/host/run.sh (rerun myself): golden 11/11, touch 13/13, extra 32/32 + fuzz clean, WSQ all pass, cursor 32/32.
- Rebuild with the builder's command into ~/crowpanel/build-oref-k1: OK, flash 1731367 B, RAM 54352 B (identical to BUILD-k1.md; +8056 / +168 vs ff256e3).
- Contract fuzz: the real menu from the preview (GET knob-menu, case ot3-20261114-case3; case label stripped) loaded with menu.h,
  200k random inputs x 2 seeds through nav::step, every distinct cursor from cursor::fromNav + buildJson, checked by a Python port of
  knob-cursor/route.ts POST (ae5b374) + the gateway's forwardCursor (aa21d32). 930 distinct cursors: 924 accepted, 6 rejected (R1, R2).
  All confirm/offset cursors (768) over every drug, urine and blood-loss item were accepted: ids, section = item section, value in options, unit = unit_label, offsetMin in {0,2,5,10}.

## Findings
R1 BLOCKER - "saved" (and the "Case changed" notice) sends section null; the app returns 400 "The section is not valid."
  route.ts: `if (rawSection === null ? screen !== "no_case" : ...)` - section may be null only on no_case. cursor.h: `case RESULT: c.screen = "saved";` (no section);
  `case NOTICE: ... "home"` (no section). Every save shows Result for 10 s, so each save produces 400s (first send + keep-alive at 5 s); the mirror keeps the
  previous confirm/offset cursor instead. Fuzz example: {"screen":"saved","section":null,"path":[],"item":null,...} -> 400.
  Fix: for RESULT and the non-"No active case" NOTICE set hasSection, section = s.menu->home[s.sec].id (bounds-check s.sec; fall back to home[0]).
  Add a host test: every screen except no_case has a section in SECTION_IDS.

R2 BLOCKER - item "last" on the Case list; the app returns 400 "The path or the item is not in the menu of this case."
  The menu's case and last nodes have no id; cursor.h idOf() falls back to nav::keyOf() ("case"/"last"). "last" is not in indexMenu -> 400 whenever the
  cursor rests on "Last 5 entries" (a normal place). "case" passes only by accident (it is the section id).
  Fix: idOf() = n.id only; when it is empty, hasItem = false (item null). The spec says node ids exactly as in the menu.

R3 FIX SOON - no_case is sent with the stale menu caseId. noCaseInput keeps s.menu, so cid stays the old case; the gateway forwards (string caseId), the app
  answers 409 (active case is null), repeated by the 5 s keep-alive while no_case. The gateway drops null caseId, so no_case can never reach the app on
  this path anyway. Fix: in cursorTick treat s.noCase as not eligible (drop()), or stop keep-alive on no_case. Mirror is unaffected (current() clears on case change).

R4 FIX SOON - value printed with %.7g. The app compares value to options with exact equality; a tray dose with more than 7 significant digits
  (doseOptions always includes the exact tray dose) would be rounded and refused ("The value is not one the item offers."). Real menu today: max 3 digits.
  Fix: jnum non-integers with "%.17g" (round-trips the double ArduinoJson parsed).

R5 FIX SOON - seq restarts at 1 after a knob reboot. store.put ignores seq <= held seq from the same device while the held one is fresh (15 s, and ignored
  messages do not refresh it), so after a reboot within 15 s of the last cursor the mirror freezes for up to 15 s. Fix: seed Tracker.seq at boot from
  esp_random() >> 2 (no NVS), or accept the 15 s gap and document it.

R6 NIT - commit() happens on cursorPost (slot write), not on send. If the socket drops between post and send the cursor is freed unsent; on Home there is
  no keep-alive, so the final "home" can be lost and the mirror shows the old place until the 15 s expiry. Acceptable for display-only.

R7 NIT - the builder's host test asserts the spec, not the app: it accepts "saved" with null section and never feeds a real gateway menu. Add a
  contract test that loads a captured knob-menu fixture and checks the route.ts rules (my /tmp/oref-k1/walk.cpp + validate.py can be copied).

## Checked and OK
- Envelope: type "cursor", top-level seq (gateway requires safe integer) and cursor.seq, caseId string matching the gateway CASE_ID; demo:/empty never sent.
- Gateway aa21d32: cursor branch runs before allowed(), so cursors never use the 5/s entry limit; own limit 12/s sliding 1 s per device; latest-wins while a POST is in flight; no reply, no retry.
  Firmware max rate 10/s (100 ms coalesce) + keep-alive 0.2/s - under 12/s.
- Body size about 250 B (app cap 4096); path <= menu depth 6 (app cap 8); ids <= 120 in the real menu.
- Threads: curMu held only for strdup/free/pointer swap; ws task takes with timeout 0 and sends outside the mutex; main loop never blocks (take 0, retry next loop);
  cursorClear (portMAX_DELAY) runs only in the ws task and the main side holds briefly. No LVGL in the ws task. One slot, no heap growth per message (strdup freed in the ws task or on replace).
- Entry queue: txq send loop unchanged; wsFlushTx now also clears the cursor slot on connect/disconnect/stop/reconnect; nothing queued can precede hello any more than before.
  cursorReady() needs welcomed, so no cursor before welcome. Serial bridge mode never sends cursors.
- No LittleFS/NVS writes in the diff. Keep-alive stops on home and while the link is down (drop() each loop); one current cursor on link-up.
- millis wrap: uint32 subtraction; host test covers it. seq uint32 (wraps after 4e9 messages - irrelevant).
- JSON escaping: quote, backslash and control chars escaped; UTF-8 passed through; std::string, no fixed buffer, no truncation.

## To reach GO
Fix R1 and R2 (cursor.h only, a few lines), add the contract test (R7), rerun run.sh and rebuild. R3-R5 can ride along.
