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

## Phase 4 part C (app at 8c11ebf)

- F14: `takeTime()` in `knob/net.h` serves `welcome` and the answers to the knob's `menu` request. The range starts at the oldest request of its kind still unanswered on the link (`helloOpenAt`, `menuOpenAt`), not at `out.sentAt`: after the 20 s reply timeout a second request goes out, and the first answer would get too narrow a range. A `welcome` with no `hello` out changes nothing, except the first.
- F10: Remove on an unreadable entry deletes the file; no cancel.
- Hint of a waiting row: `waiting · press: choose`.
- Host fakes: the fake gateway's answer to `menu` now has `now`; a push has none.
- Checks: golden 11/11, touch 13/13, extras 38/38, fuzz clean; cursor 32, contract 16, hold 46, queue 21, proto 122, knob 17, ui 32; nav-diff seeds 6-10, 3000 x 60: 0 differences; 42 planted faults caught.
- ESP32 build (Yoga, code at 53014a8): EXIT 0, 1775931 bytes (10%), RAM 54576 (16%), 65 warnings, same set as the 9f07869 baseline; bin sha256 d9b6e7208532d753255553c1a3718714d2bd116a9f398d629fe82ae24d87b0eb.
- Not checked: any device, the real gateway, a real server clock change.

## Version 6 (app at 7800c1d), 26 Dec

- `knob/nav.h` ports nav.ts version 6. TS `HOLD_MS` is `HOLD_BEGAN_MS` here, because knob.ino has a macro `HOLD_MS`. `knob.ino` is unchanged.
- `shiftWindows` moves `hand` and the held screen's `since`.
- Stored entry whose file cannot be deleted: `Book::stored` (never sent again this power-on; a cancel for it asks the server and may go while the file is there). `book.never` alone would have made a cancel delete locally. If the file still cannot be deleted at the cancel's ok and the knob restarts, the entry is sent once more.
- First welcome takes the later end of the range.
- Checks: golden 11/11, touch 13/13, extras 42/42; cursor 32, contract 16, hold 46, queue 21, proto 133, knob 23, ui 32; nav-diff seeds 11-13, 2000 x 80 (480,000 inputs): 0 differences. Planted faults not run for this version.
- Open: `EV_SWIPE` and `EV_TOUCHHOLD` are sent when the finger lifts. A finger that rested since before a message came up and lifts more than 1 s later counts as an input on it. The fix is in the input code, which was not to be changed.
- Open (nav.ts too): after `seen` of a refused cancel, a later `undone` ok leaves the row.
- ESP32 build: done with round 2, below.

## Review round 2 (GO for cc6f9d5), 26 Dec

Commits: 6444076 (net.h, hold.h), 09cf232 (cursor.h), 773c570 (tests; the code that was built).

- The four lines of the review are in. One differs from the reviewer's tested line: in `sendNext` an entry with no time gets it through `assignTime(seq)`, which opens only that file. `assignTimes()` there would open every file each minute while the flash stays full. `sendNext` walks local copies of the list.
- `cursor.h`: with no active case the mirror is `no_case` with no section on every screen.
- The review's simulation is in `tools/host/sim/` with its judgement unchanged; `orders.h` adds five fixed orders, each also with a power cut at every flash change. `run.sh` runs the orders and `NOSHORT=1 ... random 1 4000 real`.
- Checks on 773c570: `run.sh` exit 0; golden 11/11, touch 13/13, extras 42/42; cursor 33, contract 16, hold 46, queue 21, proto 140, knob 23, ui 32; sim orders 70 runs and 4,000 random runs, 0 violations; nav-diff against nav.ts 7800c1d, seeds 21 22, 1000 x 60 each (120,000 inputs): 0 differences.
- Planted faults, one at a time: `run.sh` fails for all seven (a to g). The simulation alone also reports all seven: bad runs a 679 of 4,000, b 3,140, c 228, d 2, e 17 (random); f 1 (only the fixed order); g 4 (fixed orders). The catch of d by random runs is thin; f depends on the fixed order.
- Not part of `run.sh`, same counts on cc6f9d5 and 773c570: without `real` 1 run of 4,000 ends "cancelled, stands, nobody told" (needs a refusal that the app's rules never give); `real flash` 108 of 4,000 runs report (flash that refuses writes or deletes; they read as the review's accepted notes, not each one proved).

### ESP32 build of 773c570 (Yoga, `~/crowpanel/build-late-773c570`)

- Exit 0. Program 1,786,647 bytes (10%), RAM 54,616 bytes (16%). 65 warnings, the same set as the build before.
- sha256 `knob.ino.bin` 8b53a0a4493f3303780328fbc1c7e08aad3ac48620dffd9594a29cd2b3783f7f
- sha256 bootloader b68c1ed33c43a4290375213f24d608c125e31e22880d16d4a5dcba89e083716d
- sha256 partitions 9449a7020364b6a821261c8962f7683850809e13a8cd6c31dde7fe53308126b5
- `strings`: the version text `knob-fw 1.1 2026-12-25` is there. No known Wi-Fi name, no JWT-like word. The four `PRIVATE KEY` matches are header lines with no key data after them. No long hex or base64 word that the build before did not have. No ssid, password or token literal in `knob/`.
- Not flashed. No USB port opened.
