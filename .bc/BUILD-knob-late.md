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
- 34 faults planted by hand-written replacements, each caught by one of these tests (list in the hand-over).
- "A new dose goes out within 25 s" holds once the failing entries have each been tried. Counts are in RAM: after a restart all are 0 and the oldest go first (3.3), so 4 silent entries delay a newer one by about 80 s once.
