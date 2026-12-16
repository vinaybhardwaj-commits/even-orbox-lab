# REPORT FW2a (Sonnet 5.5)

Reference: demo/knob @ 0097c67 (golden.json same as d437daf) (t4), copied read-only to ref/ (nav.ts, golden.json, types.ts, SOURCE.txt). Firmware: knob-fw2a 0.1, Yoga only, no network code.

## Result (on the device, serial `golden`)
- knob sequences 11/11 PASS, touch sequences 13/13 PASS (includes the 2 touchHold sequences and the undo-by-touch one).
- extra rules 16/16 PASS (undo window at input time, cursor 0, refresh by item id, Confirm refresh, step buttons, G1 tap opens Confirm with Save, case switch needs 2 presses, Last/CancelConfirm, touchHold rules, other-case menu gating with stale request id, Confirm whose item is gone, Back label).
- swipe-only fuzz: 500 sequences (about 3000 swipes each run), 0 violations (no store, undo, cancel or case switch).
- `selftest enc` 8/8 PASS (ISR path unchanged). Queue seq and entry, config (panel) and the loaded menu persist over reboot. Logger resumed in state Ss after every session. Factory backup not touched.

## Built
- knob/nav.h: C++ port of nav.ts @ d437daf (touchHold input, Confirm keeps its node and shows "This item changed, go back" if the item is gone, other-case menu accepted only while that switch loads, Back vs Cancel entry). Host rule for request ids: Effect.req / Input.req (0 = refresh of open case).
- knob/golden.h + golden_data.h: runner + fuzz. JSON nesting limit raised to 32 (new golden is 11 deep).
- Touch: CST816D read at 0x15. Swipe/tap are derived from coordinates (threshold SW/7). A still touch of 700 ms or more = touchHold. Chip gesture byte is logged (`gestures`, `touchlog on`).
- Screens drawn from screen(): header, title, rows, selected row, hint, buttons (Save, Back, step -50/+50/+100/+250 on totals, Undo, Keep...), ring colour. `panel 128|146|auto` runtime config (default 1.28).
- Serial: golden, fuzz [n], gesture up|down|left|right|tap|hold, gestures, sim turn/press/hold/tap/button, view, menu load/c/end/clear, touchlog, plus FW1 commands. tools/menu_load.py sends a menu in chunks.
- Menu: real route output for open-maxfac-hyled (ref/menu_facial.json, 21 home nodes) loaded and stored in /menu.json; currently active on the device (`menu clear` returns to the golden fixture).

## UNVERIFIED (needs a human)
- Which gesture codes the CST816D reports: nothing was swiped. Direction is taken from coordinates, so the chip code is not needed, but it is unconfirmed.
- Touch swipe direction sign (finger up = "up", next page), tap hit-testing on the rows and buttons, and long-press time on the real glass.
- Look of the screens on the round panel (text clipping near the edge, button positions) and the 1.46 inch layout (never run).
- Glyphs: Montserrat has no ‹ › − — ·, so the display draws ASCII stand-ins ("<", ">", "-", "|"); nav and golden strings are unchanged.
- Clock shown on Result is uptime (no gateway time yet); Last list is not rehydrated from the queue after reboot.
- Case switch has no gateway: the knob returns Home on the loaded case after the second press.
- Knob physical hold 1 s and press on the real encoder (only the pin-driven selftest passed).
