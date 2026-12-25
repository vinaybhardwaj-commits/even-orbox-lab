# Build notes: knob-late

The workspace was lost on 25 Dec 2026. The notes of phases 1 and 2 went with it.
Also lost, to be written again: tools/host check.h, netstub.h, stubs/, the Arduino.h changes, hold-test, queue-test, proto-test, nav-diff.
ui-shot.sh and ui-shot.cpp need netstub.h and stubs/ before they build.

## Phase 3
- nav.ts a5173fd ported; nav-diff compares `held` of each row (seeds 1 2 3, 0 differences).
- Held rows are amber; only the selected row scrolls, and a redraw of the same row does not restart it (ui-shot.sh fails if it does).
- The refused Result is fitted: the server sentence is cut, the "Kept in Case" line is not.
- An undo that gets `retry`, no reply or `error` ten times steps aside for a minute. `refused()` writes the file only when held or why changes.
- .bc/SPEC-knob-late.md here is older than the coordinator's copy (section 1.3); not changed by the builder.
