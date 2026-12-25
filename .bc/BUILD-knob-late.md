# Build notes: knob-late

The workspace was lost on 25 Dec 2026. The notes of phases 1 and 2 went with it.
Phase 4 wrote the tools/host files again. nav-diff comes with the nav port.

## Phase 3
- nav.ts a5173fd ported; nav-diff compares `held` of each row (seeds 1 2 3, 0 differences).
- Held rows are amber; only the selected row scrolls, and a redraw of the same row does not restart it (ui-shot.sh fails if it does).
- The refused Result is fitted: the server sentence is cut, the "Kept in Case" line is not.
- An undo that gets `retry`, no reply or `error` ten times steps aside for a minute. `refused()` writes the file only when held or why changes.
- .bc/SPEC-knob-late.md here is older than the coordinator's copy (section 1.3); not changed by the builder.

## Phase 4, part A (spec version 4)
- tools/host: hold-test, queue-test, proto-test (net.h with a played gateway), knob-test (feed() and the state from flash, cut out by cut.sh), ui-test (screen code under LVGL).
- Run: AJ=<ArduinoJson src> LVGL=<lvgl 9.1.0> ./run.sh
- Faults planted by hand-written replacements were each caught by one of these tests (list in the hand-over).
- "A new dose goes out within 25 s" holds once the failing entries have each been tried. Counts are in RAM: after a restart all are 0 and the oldest go first (3.3), so 4 silent entries delay a newer one by about 80 s once.

## Phase 4, part B
- nav.ts 625cdc7 ported. ref/ and knob/golden_data.h come from that commit; knob/fixture.h (the practice menu) is still the 66c2018 one.
- tools/host/nav-diff.sh [runs steps seeds] (node 22): 5 seeds x 3000 runs x 60 steps, 0 differences.
- ESP32 build on the Yoga of knob/ at 4ce6f9a: 65 warnings, the same set as at 9f07869; 1775307 bytes of program, 54560 bytes of RAM;
  knob.ino.bin sha256 b70bd5324b7dd41d89d08609fe8a1862b35f4f85c16c681c385925563ddd2bbd.
- Not run on a device.
