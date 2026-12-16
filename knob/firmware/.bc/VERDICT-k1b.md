# VERDICT K1b (9f07869 vs 7224d35) - GO
Refuter: claude-opus-5-5. Read-only on the builder's tree; experiments in /tmp/oref-k1 (Yoga). Gateway read at 65987dd (demo/knob-gw-k2), app at ae5b374.

## Reruns
- tools/host/run.sh: golden 11/11, touch 13/13, extra 32/32 + fuzz clean, WSQ all pass, cursor 32/32, contract 16/16.
- Own rebuild ~/crowpanel/build-oref-k1b: OK, flash 1732043 B (+8732 vs ff256e3), RAM 54352 B. Matches BUILD-k1.md.
- Contract fuzz 200k inputs x 2 seeds x 2 menus (my preview capture + tools/host/menu_preview.json): 918 distinct cursors per menu, 918 accepted, 0 rejected
  (Python port of route.ts POST + gateway 65987dd forwardCursor: null caseId only with no_case, 4096 B cap, safe-integer seq).

## Earlier findings
- R1 closed: saved and "Case changed" carry section = home[s.sec] (bad s.sec falls back to home[0]); tested directly.
- R2 closed: item = n.id only; "last"/"case" rows give item null. 0 path/item rejects in fuzz.
- R3 closed: no_case sends caseId null; gateway 65987dd forwards null; app takes null with no_case (section null allowed there).
- R4 closed for real menus: every option of all 11 adjust nodes prints exactly as the menu JSON (0.15, 0.25, 7.5, 22.5 ...). See N1.
- R5 closed: seq = max(last+1, nowMs()); cursorReady needs welcomed, so the clock is set; the clock is set once per boot (if !synced), so a later
  welcome with an earlier clock cannot move it; tested nextSeq(earlier floor) -> last+1 (rises). Epoch ms is about 1.8e12 < 2^53.
- R7 closed: contract-test.cpp + fixture. The fixture holds no patient name or UHID: case label "OT3 case (fixture)", case node label empty, keys are menu/clinical-entry keys only.

## Entry/nav byte check (menu.h change)
- Node::options is still as<double>() and used by nav/bodyWith; Node::exact is used only by cursor.h.
- Same 200k-input walks compiled against 7224d35 and 9f07869: every Effect (kind, offset, caseId, line, body) and every screen key is byte-identical.
  That is 5807 / 5358 effects per seed, including drug, fluid, blood, event, position, loss, surgical and line stores.

## New nits (no blocker)
- N1 nit: "exact" is ArduinoJson's re-serialised text, not the raw token: 33.333333333333336 comes back as 33.33333333, and the app would refuse that value
  ("not one the item offers"). The doseOptions output today has <= 4 significant digits, so only an odd typed tray dose could hit this. Fix if wanted: keep the raw option
  token (deserialize with a filter + scan the text), or build with ARDUINOJSON_USE_DOUBLE=1 and check that the serializer prints 17 digits.
- N2 nit: the host tests use the host ArduinoJson float/double storage; the device build may store differently. The output is still the shortest round-trip of
  whatever exact holds, so the result is the same unless N1 applies. Worth one look at the first live cursor of a 0.15/0.25 dose on the gateway log.
- N3 nit: after a reboot, if the gateway clock is behind the old seq, the app ignores the new cursors for at most 15 s (store expiry). This comes from the design.
- Carried R6 (commit on post, not on send) is still a nit.
