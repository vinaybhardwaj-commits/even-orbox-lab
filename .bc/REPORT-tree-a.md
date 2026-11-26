# Knob tree A: nine sections (branch demo/knob-tree, from demo/knob-int 43edb87)
Built by: Sonnet 5.5 (claude-sonnet-5-5), Builder.

## What changed
- types.ts: new `SectionNode {kind:"section", id, label, icon, children, direct?}`; Menu v is 2; `home` is `SectionNode[]`.
- menu.ts: Home is exactly nine sections: drugs(pill), case(clipboard-list), blood(droplet), problem(alert-triangle), position(bed), fluids(bottle), urine(flask, direct), bloodloss(ripple, direct), events(flag). Case holds [last, case]. Events holds the events row, then the "More" list last. No vocabulary words added; vocab.ts untouched.
- nav.ts: State gets `sec` (section last entered). Press/tap on a section enters its list (path [id], cursor on first row) or, for `direct` sections, opens the Confirm of the total at once (path [id]). Back/swipe-right from such a Confirm returns to Home on that section. Home turn = next/previous; Home swipe left = previous, right = next (wrap, never stores). Every return to Home (Result leave/timeout, undo, leaving Last/Case, Case switch to same case) lands on `sec`; a switched case's menu ends at Home 0 with sec 0. Labels: "Last 5 entries", "Switch case". screen() on Home exposes `sections [{index,label,icon,selected,total?}]` and, on a loss section, `value: "so far N mL"`.
- sim.tsx: Home draws the icon ring (lucide icons stand in for the Tabler names), centre shows label, "so far N mL", case header, hint.
- nav.test.mjs rewritten for the new tree; golden.json regenerated (golden format v 3).
- knob-gateway/e2e/device.mjs: three expectations that depended on Home shape (9 sections, dex under Drugs, blood-loss node under bloodloss).
- All safety rules untouched in code paths: G0, touchHold, other-case menu only while loading, open Confirm keeps node and "This item changed, go back", A8, undo window at input time, dose options, duplicate guard (gateway untouched).

## Counts
- tsc --noEmit: 0 errors.
- nav tests: 42 tests, 42 pass(new cases: v2 ring/order/wrap, enter all 9 sections, fentanyl 5 inputs, direct totals, Home swipe, Result return to section, Case section).
- golden.json: 11 knob sequences + 13 touch sequences.
- knob-gateway npm test: 63 pass, 0 fail.
- e2e device.mjs: passed=136 failed=0 (same total as before). Run on app port 43145 (next dev --webpack, store /tmp/knob-tree-store) and gateway 43146 (config /tmp/knob-tree-gw.json); both stopped by PID afterwards.
- GET /knob-sim?transport=direct on 43145: HTTP 200 (client-rendered ring not visually checked; no browser).

## Fentanyl path (exact)
From Home 0 (Drugs): press (enter Drugs), turn x2 (glycopyrrolate, midazolam, then fentanyl), press (opens Confirm at tray dose 100 mcg), press (stores). 5 inputs, 4 moves, 2 detents. Four inputs store nothing.

## Judgement calls / open issues
1. Move budget: the old golden rule "at most 4 moves" cannot hold for non-total drugs and "Fentanyl 50" (press, turns, press, turns, press = 5 moves). Raised the asserted cap to 5 moves (touch too). Detents cap 8 unchanged.
2. Result: swipe left/up/down on a Result still does nothing (as before); only turn, press, tap, swipe right, tick and hold leave it. Spec says "any other input returns Home"; I kept the old behaviour to avoid changing swipe semantics. Easy to widen if wanted.
3. Hold/touchHold on Home no longer opens Offset (Home has no entries now); Offset is reached from list rows and Confirms.
4. Sim uses lucide icons (no Tabler package installed); firmware must map the Tabler names itself.
5. Worktree has untracked symlinks node_modules and knob-gateway/node_modules to demo-knob-int (needed to run; knob-gateway/node_modules not committed; Turbopack rejects the symlink, so next dev used --webpack).
6. /knob-sim served by next dev leaves ignored .next in the worktree.

## Fix order A9 (after the Opus review, verdict GO)
Built by Sonnet 5.5 (claude-sonnet-5-5). Each fix has a regression test (nav.test.mjs, tests prefixed "A9").
- B1: refresh() now runs the same check on the screen an Offset returns to (`refreshedMode`, shared with Home/list/Confirm). Offset over a gone Confirm marks it gone; a press or Save on such an Offset only returns to the "This item changed, go back" Confirm and never stores. Offset over a vanished list falls back to Home on the section used. The TypeError repro (regional, press, turn x7, press, turn x2, hold, refresh general, hold, press) no longer throws; the stored vanished dex "Start at" repro stores nothing.
- F1: back from a vanished Confirm (press, hold, Back button, swipe right) goes to the nearest list level that still exists, else Home.
- F2: swipe right or knob hold from Last 5 / Switch case goes to the Case list, cursor on that row (touchHold still does nothing there).
- F3: swipe up/down on Home moves one section (up previous, down next, wraps). Lists keep the 5-row page.
- F4: press on any list entry opens its Confirm (touch already did); nothing stores from a list. Golden knob sequences gain one press each for entries (Induction 3 B/P, fluid, problem, position, dex start/stop); move cap raised 5 to 6 (dex Start is 6 moves: press, 7 turns, press, turn, press, press). Touch golden unchanged. E2E needed no edit: it replays golden.
- Counts: tsc 0 errors; nav tests 47/47; golden 11 knob + 13 touch sequences (regenerated by the test run); gateway 63/63; E2E device.mjs 136 passed 0 failed; /knob-sim 200. Ports 43145/43146, stopped by PID.
- Known remaining: an Offset opened from a list row whose entry has since vanished from that list still stores the captured entry (reviewer did not list it).

## Fix A9b
Built by Sonnet 5.5 (claude-sonnet-5-5). An Offset opened from a list row now carries `src` (list path and row id). On press or Save, if that row is no longer in the menu, nothing stores: it returns to the nearest list level that still exists (cursor kept when the list is the same), else Home on the section. Rows still present store as before. Test: "A9b ..." (row gone, list gone, section gone, row kept, plain Position row). Counts: tsc 0 errors; nav tests 48/48; golden unchanged (11 knob + 13 touch); gateway 63/63; E2E 136 passed 0 failed; /knob-sim 200; ports 43145/43146 stopped.

## Order A10 (OT binding; the OR Box sets the active case)
Built by Sonnet 5.5 (claude-sonnet-5-5), on top of 27b8c15.
- App: `src/lib/knob/active.ts` keeps OT -> caseId in `knob-active-cases.json` in the bench state dir; `/api/anaes-record/active` GET ?ot= returns {ot, caseId|null, label?}; POST {ot, caseId|null} sets it (the app has no auth layer on its write routes, so it is as open as the anaes-record POST). The bench store for OT3 is left empty.
- Gateway: devices are `{tokenHash, ot}`; the old string form reads as ot null (never an active case). knob1 = "OT3" (config.example.json and tests). It reads the OT's active case after welcome and every 5 s and pushes `menu` or `no_case` only on a change. The `cases` message is gone; a `menu` request answers with the active case's menu. add and void for any other case id are refused "case_closed" (after the stored-seq duplicate check, so a resend still gets its dup ack). Exception: a void of the device's own last entry within 10 s of its store (SeqInfo.at). An app that cannot say what is active fails closed (retry). Demo case ids fail the case id pattern.
- nav.ts: Switch case, loading mode, cases input, state.cases and switch_case removed. New `no_case` input (Home "No active case", only the read-only Case section opens, nothing stores). A menu for another case drops an open Confirm/Offset, shows "Case changed" 3 s, then Home on the same section; a Result and its undo window stay. Case section is [active-case row (read only), Last 5 entries]. error "case_closed" gives status closed: the knob keeps the entry and Last 5 shows "Not sent: case closed". menu.ts: `buildMenu(..., {demo:true})` gives demo:true and a `demo:` case id; golden.json menus use it.
- Sim: `?ot=` follows the OT's active case (5 s); `?caseId=` stays a fixed case; no switch.
- Counts: tsc 0 errors; nav tests 52/52; golden 11 knob + 13 touch sequences; gateway 75/75 (63 before; integration run against the test app 1/1); E2E device.mjs 146 passed 0 failed (136 before; step 9 added: no_case push, case_closed, 10 s void exception, push back); /knob-sim 200 (?ot= and ?caseId=). Ports 43145/43146 stopped by PID. The live knob-gw-bench service was not touched.
- E2E note: /tmp/knob-int-token had changed (09:59) and no longer matched /tmp/knob-tree-gw.json, so this run used its own token file /tmp/knob-tree-token.

## Order A10b (on 5da862b; code commit 66c2018)
Built by Sonnet 5.5 (claude-sonnet-5-5).
- B1: the duplicate path keeps the stored `at` (no new stamp) and never sets lastSeq; only a real add does. Regression test: wipe the state, resend seq 5 (dup ok), undo 5 and 6 are refused case_closed, no void written.
- POST /active: application/json only (415), a present Origin must equal the request host (403), OT allow-list ORBOX_KNOB_OTS (default OT1,OT2,OT3; 400), one case active in one OT (set it elsewhere clears the first), one audit line per change (stdout and knob-active-audit.jsonl in the store dir; OT, old, new, time). active.ts also uses null-prototype objects.
- App anaes-record POST: an add whose entry `from` starts with knob: needs `ot` and the case must be that OT's active case, else 409 "case_closed" (the gateway maps it to the ack error case_closed). The gateway and the sim pass `ot`; the sim in ?caseId= mode (no OT) can no longer write knob entries.
- Counts: tsc 0 errors (app and gateway); nav tests 52/52; golden 11 + 13; gateway 78/78 (75 + 3); E2E 146/0; /knob-sim 200; live curl checks of 415, 403, OT9, move between OTs, add with no/wrong/right ot. Test ports stopped by PID.
- B2 staged, not restarted: gateway copy in ~/srv/knob-gw-bench/66c2018 (dist, ws, package.json; smoke-started on a test port and stopped); config ~/.config/knob-gw-bench/knob-gateway.A10.json (knob1 = {tokenHash copied, ot OT3}; the old config file is unchanged); unit text in ~/srv/knob-gw-bench/66c2018/knob-gw-bench.service.new (WorkingDirectory ~/.config/knob-gw-bench, ExecStart the frozen dist). The installed unit still points at the worktree dist.
- To switch: copy the .new unit over ~/.config/systemd/user/knob-gw-bench.service, daemon-reload, restart. Rollback: restore the old unit text (WorkingDirectory ~/wt/demo-knob-tree/knob-gateway, old config), restart; but the worktree dist is now A10 code, so a rollback needs the old config form to be read as ot null (which disables the knob). Bench app is knob-bench.service from the frozen ~/srv/knob-bench-43edb87 (branch demo/knob-int, `next start` on 43147, no /active route). Safest update: a new frozen copy ~/srv/knob-bench-66c2018 (git archive of 66c2018, node_modules copied, `next build`), same env (same ORBOX_NOTE_STORE_DIR and cases dir), change the unit's WorkingDirectory, restart; keep the 43edb87 dir for rollback. Order: app first, then gateway; then POST OT3 active. Note the new app serves menu v2 (nine sections), so the knob firmware must match.
- HOLD kept: the rule for an add whose case is no longer active is unchanged.

## Order A10c (on 66c2018)
Built by Sonnet 5.5 (claude-sonnet-5-5). Tests: src/lib/knob/app-guard.test.mjs (calls the route handlers; 3 tests).
1. The app's knob-add check runs on the trimmed and cleaned `from` (leading space, tabs, capitals, second entry of a pair): 409 case_closed.
2. Host allow-list (ORBOX_ALLOWED_HOSTS; default localhost, 127.0.0.1, [::1], 100.86.4.104; "host" = any port, "host:port" = that port) on POST /active and on knob adds and voids: 403 otherwise.
3. Knob voids (by "Knob <device>" or an `ot`) need the OT's active case; the exception is read from the record, not asserted: every target is the device's newest knob entry (`from` knob:<device>:<seq>) and made under 10 s ago. The gateway and the sim now pass `ot` on a void.
- Counts: tsc app 0 errors; nav tests 52/52; golden unchanged (11 + 13); gateway 78/78; app-guard 3/3; E2E 146/0; /knob-sim 200; test ports stopped. Nothing installed or restarted. The frozen copy in ~/srv/knob-gw-bench/66c2018 predates A10c (gateway change here is only the `ot` on a void): rebuild a new frozen copy before switching.

## A10c staging at aac6f7c, and A10d (F2, F3)
Built by Sonnet 5.5 (claude-sonnet-5-5). Staged, nothing installed or restarted:
- App: ~/srv/knob-bench-aac6f7c (git archive, hard-linked node_modules, `next build --webpack`), knob-bench.service.new beside it (same env and store dir as the live unit, plus ORBOX_ALLOWED_HOSTS=100.86.4.104:43147,localhost,127.0.0.1). Smoke on 43145 with a temp store: GET /active?ot=OT3 200, foreign Host POST 403; stopped.
- Gateway: ~/srv/knob-gw-bench/aac6f7c (built from the archive), knob-gw-bench.service.new; config is the existing ~/.config/knob-gw-bench/knob-gateway.A10.json (knob1 = {same hash, ot OT3}, app 43147). Smoke-started on a test port, stopped.
- Live knob-gw-bench still runs the worktree dist (now A10d code) with the OLD config; a restart without the switch below disables knob1.
- A10d (F2, F3 of the verdict): a void is a knob void when a target entry has a knob `from` (not by `by`); an add whose `by` looks like a knob (case, spaces, zero-width, NBSP, underscore ignored) is treated as a knob add. Tests in app-guard.test.mjs (5 total). Counts: tsc 0; nav 52/52; gateway 78/78; app-guard 5/5; E2E 146/0.

## A10e (on 8ff3c49)
Built by Sonnet 5.5 (claude-sonnet-5-5). B1: a void whose only knob sign is the target's `from` (no `by` mark, no `ot`: the tablet) is accepted when the case is active in any allowed OT; on a closed case only the device's own-newest 10 s exception applies. A void marked as a knob (`by` form or `ot`) keeps the old rule. B2: `by` is a knob only when it is exactly `Knob <device-name>` after NFKC and removal of format characters; Knobloch, Knoblauch A, knobby, K. Nobel, Knobg, Knob_g are tablet writes; F2/F3 evasions (zero-width, NBSP, full-width, case) stay refused. Tests: app-guard.test.mjs 7/7. Counts: tsc 0; nav 52/52; gateway 78/78; E2E 146/0. Staged aac6f7c copies untouched; nothing live changed (a new frozen app copy is needed to carry A10e).
