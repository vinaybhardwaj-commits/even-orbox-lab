# REPORT fw-tree (Sonnet 5.5, claude-sonnet-5-5, Builder)

Reference: t4 demo/knob-tree @ daa5271 (read-only copy in ref/: nav.ts, types.ts, menu.ts, golden.json v3). Firmware: knob-fw-tree 0.1, Yoga build, flashed to the knob (/dev/ttyACM1, Espressif MAC 44:bd:8d:71:d5:9c, confirmed in /dev/serial/by-id).

## Result
- Host-side golden runner: none exists; the runner is the C++ one in golden.h and runs on the device.
- On-device `golden`: knob 11/11 PASS, touch 13/13 PASS, extra rules 19/19 PASS, fuzz 500 sequences (3200 swipes) 0 violations. GOLDEN ALL PASS.
- Compile: no errors. Flash 1696343 bytes (10% of 16 MB), RAM globals 54008 bytes (16%).
- Boot log: `queue ok, menu ok from baked fixture.json (9 home nodes, case "OT 1 - demo orthopaedic case")` and `UI: Home drawn, 9 sections, selected 0 "Drugs" icon=pill`. On the Blood loss section: `UI: Home drawn, 9 sections, selected 7 "Blood loss" icon=ripple sub=so far 0 mL`. Device left on Home (Drugs) after a reset.

## Changes
- menu.h: node kind SECTION (icon, direct); menu v2 only; Home must be all sections. A stored v1 /menu.json no longer loads (removed with `menu clear`); boot menu is now the baked fixture.json (fixture.h), falling back to golden "general".
- nav.h: port of 43edb87..daa5271: State.sec; section press enters its list (path [id], cursor 1) or, for direct sections (Urine total, Blood loss), opens the Confirm at once; Back or swipe right from that Confirm returns to Home on the section; Home swipe left/right = previous/next section (wrap, never stores); every Home return lands on sec (store timeout, undo, Result leave, leaving Last or Case); a switched case ends at Home 0, sec 0; labels "Last 5 entries" and "Switch case"; screen() has sections (index, label, icon, selected, total) and value "so far N mL" on a loss section; Screen.icon on lists. The FW2a host rules (request ids, other-case gating, vanished Confirm) are unchanged.
- golden.h: runner reads golden v3 (move cap 5, undo returns to sec); extras rewritten for the new tree (19 rules, 8 new: nine sections and icons, Home wrap and swipe, direct totals, return to section, Last/Case return); fuzz prefixes rewritten.
- golden_data.h from ref/golden.json; fixture.json and fixture.h rebuilt with the app's buildMenu (demo-case-1, "OT 1 - demo orthopaedic case", empty record, no patient data).
- knob.ino: Home screen drawn as a ring (radius 140 px on 360, 44 px circles, selected on #2b5fa8), centre icon 64 px, name Montserrat 26, grey "so far N mL" (or "record signed: entries refused"); header, title and hint are hidden on Home. Lists show the section icon and name small in the title. A tap on an icon opens that section; a tap on the centre opens the selected one. Lists, Confirm, Result, Offset, Case and Last are as before. Panel and init code untouched. Net code untouched.

## Icons
Tabler Icons (MIT) webfont tabler-icons.ttf from npm @tabler/icons-webfont 3.53.0 (the only package fetched besides lv_font_conv 1.5.3, both via npm into ~/crowpanel/fontbuild). tools/make_icons.sh builds knob/ui_icons28.c (28 px, fallback Montserrat 16 so a title can mix glyph and text) and knob/ui_icons64.c (64 px) with lv_font_conv, 4 bpp, only nine code points: pill EC44, clipboard-list EA6D, droplet EA97, alert-triangle EA06, bed EB5C, bottle EF0B, flask EBD2, ripple ED82, flag EAA6. Licence copied to knob/TABLER-ICONS-LICENSE.txt. No fallback shapes needed.

## UNVERIFIED (no camera, nothing looked at on the glass)
- How the ring, the 64 px icon and the 26 px name look on the round panel (clipping near the edge; the net status label at the top edge may touch the top icon by 1 to 2 px).
- Touch hit-testing on the icons and the centre; swipe direction on real glass; knob press on the real encoder (as in FW2a).
- On the 1.28 panel (240 px) the ring is scaled but the 28 px glyph is not; not tested.
- Result still ignores swipe left/up/down (as in daa5271, open issue 2 of REPORT-tree-a).
- ser.py now takes KNOB_PORT (default ACM0 as before); tools/flash.sh still flashes ttyACM0, so use arduino-cli with -p /dev/ttyACM1 inside tools/logger_guard.sh. bvt_logger.py (pid 3140884) was stopped and continued around each flash and serial session (state Ss after).

## Re-port to demo/knob-tree 9643a66 (A9, A9b)
Sonnet 5.5 (claude-sonnet-5-5). nav.h now follows daa5271..9643a66: Offset follows menu refresh (refreshedMode, Offset.src, offsetGone/offsetBack), vanished Confirm falls back to the nearest list level, swipe right / knob hold from Last and Switch case go to the Case list, Home swipe up/down moves one section, a press on a list entry opens Confirm (nothing stores from a list), move cap 6. ref/ and golden_data.h re-copied from 9643a66.
Device (flashed to ACM1, by-id MAC 44:BD:8D:71:D5:9C): knob 11/11, touch 13/13, extra rules 24/24 (new: F1, F2, F3, F4, B1, A9b), fuzz 500 sequences (3265 swipes) 0 violations. Build 1707931 bytes flash (10%), 54040 bytes RAM (16%). Device left on Home (Drugs).
Also: tools/flash.sh and tools/ser.py now find the knob by the by-id MAC path (KNOB_MAC / KNOB_PORT override). Home ring is R 134 px with 42 px circles and the status label sits at 1.2% of the height, so the label (ends about y 23) cannot touch the top icon (starts about y 25). Not looked at on the glass.
