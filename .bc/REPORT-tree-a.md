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
