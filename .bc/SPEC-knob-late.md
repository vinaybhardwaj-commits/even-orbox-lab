# SPEC knob-late: an entry that arrives after its case closed (25 Dec 2026, version 3)

Owner: OR Box Knob thread (orchestrator). Settled. A builder does not change a rule here. If a rule cannot work, stop and report it.
Version 3 takes in the first independent review: a short allowance next to another patient's case, turns for knob adds, the history written first, a second look before a refusal, and two screen rules.

## 0. The ruling and the rules that follow from it
V, 25 Dec 2026: an entry that reaches the server after its case has closed is still filed in the case it was made for, as long as that record is unsigned.

- R1. A knob entry is stored only in the case it names, and only when that case was the active case of the knob's OT **at the moment of the press**. A knob that is off line keeps showing the old case. What is pressed on it after that case closed may belong to the next patient, so it is never stored in the old case, not even when that case is made active again later.
- R2. A signed record takes no entry.
- R3. The knob deletes an entry only when the server has stored it, or when a person removes it on the knob. Every refusal keeps the entry on the knob, through a restart, and Last entries shows it.
- R4. When the server cannot be sure, it refuses. A refusal is visible on the knob. An entry in the wrong record is not.

Words. "made" is the moment of the press. `t` is the time the person stated for the event. `off` is how many minutes earlier than the press the person chose (0, 2, 5 or 10). So made = t + off minutes.

## 1. App (branch demo/knob-late, base ed85bf4)

### 1.1 src/lib/knob/active.ts and src/lib/knob/late-rule.ts
The rule itself is pure code in late-rule.ts, so the gateway's tests run the same file. active.ts reads the files and calls it.
The history of the active case is `knob-active-audit.jsonl` in the store dir. It is written already, one line per change: `{ev:"active-set", ot, old, new, at}`. With no store dir, keep the same lines in memory.

`setActive` writes the history line first and the case file second. If the app stops between the two, the old case stays active and the history has already ended it. The history line starts on a line of its own, also after a write that was cut short.

New: `MADE_SLACK_MS = 15000` for clock differences next to a time with no active case, `SWITCH_SLACK_MS = 3000` next to a time when another case was active, and
`export async function madeWhileActive(ot: string, caseId: string, earliestMs: number, latestMs: number): Promise<boolean>`
- The press happened at some moment from `earliestMs` to `latestMs`. When it is known exactly, both are the same.
- It runs in the same promise queue as `setActive`, so it never reads between the two writes of a change. A failure in it must not block later `setActive` calls, and a failed `setActive` must not block it.
- Read the current active case and the history. Walk the lines of this OT in file order. A line with `new === caseId` opens an interval at its `at`. The next line of this OT ends it: when that line's `old === caseId`, the interval is closed at its `at`. When its `old` is anything else, the history is inconsistent: drop the interval. The same line can end one interval and open the next (`old` and `new` both this case). A line that is not JSON, is not an object, has another `ev`, or whose `at` is not a date: a line that cannot be read at all drops the interval that is open at that point (it could have been its end); a readable line of another OT changes nothing.
- An interval whose end is before its start is dropped.
- Closed interval: true when the whole time from `earliest` to `latest` is inside `lower` to `upper`.
- `upper` is `end + MADE_SLACK_MS`, but never more than SWITCH_SLACK_MS after another case became active in this OT (after a direct switch: `end + SWITCH_SLACK_MS`). A press in those seconds may belong to the next patient. `lower` is the same at the start: `start - MADE_SLACK_MS`, but never more than SWITCH_SLACK_MS before another case ended. A line that cannot be read, or another case of which a line was lost, counts as another case right there.
- Open interval: it counts only when the case is the active case of the OT now. True when `latest >= lower`. When its start is in the future, the clock of the server was put back: true when `latest >= now - MADE_SLACK_MS`, so the case on the table is not locked out.
- The case is active now, but no line opens its present interval (the file or a line was lost, or the app stopped between the two writes): true when `latest >= min(at, now) - SWITCH_SLACK_MS` for the last readable line of this OT, or when this OT has no readable line. A refusal here would lock the case on the table out.
- `earliest` or `latest` not finite: false.
- History file absent: an empty history. History file present but not readable: true for the case that is active now, and for any other case throw. The route then answers 500 and the knob tries again later.

### 1.2 src/app/api/anaes-record/route.ts, the knob add only
Order of the checks: Host (403), bound device (403), `ot` shaped (409 `case_closed`), made while active (409 `case_closed`), record signed (409 `record_signed`), already on the record (409, as today), write.
- `made` in the body: ISO text of at most 40 characters. When it is there and is a date: earliest = latest = made. When it is there and is not a date: 400 "The entry has no time."
- Without `made` (older knob software does not say when the press was): the press was between `t` and `t` + the largest time choice (`Math.max(...OFFSETS_MIN)` from vocab.ts, 10 minutes). earliest = t, latest = t + 10 minutes. Every entry of a pair must pass.
- `made` is used for this check only. It is never stored. The stored entry stays byte for byte what it is today (apart from `id` and `made_at`).
- `record_signed` replaces, for knob adds only, the sentence that holds the signer's name. Map the race too: when the write fails with a 409 RecordError and the record is signed now, answer 409 `record_signed`.
- Knob adds take turns, from the check for "already on the record" to the write. The knob sends an entry again when an answer is late, and two sends of one entry at the same moment would both pass the check.
- One press can hold a pair (neostigmine with glycopyrrolate). Its entries share one `from`. Only the same thing twice under one `from` is a double entry. (A fault since the merge of 26 Nov: the app refused every pair from the knob.)
- Knob voids, tablet adds, tablet voids and every other action stay exactly as they are.

### 1.3 src/lib/knob/nav.ts (the reference for the firmware)
- `Done` gets `label?: string`, the label of the case on screen at the press (`state.menu.case.label`). `Done.status`: `"closed"` becomes `"held"`, and `"refused"` goes away as a Done status, because every final refusal is held. `error` keeps the server's text.
- `RECORD_SIGNED = "record_signed"`. `reasonOf(error)`: `case_closed` gives "case closed", `record_signed` gives "record signed", any other text that is not empty gives that text, nothing gives "refused".
- `ack` with ok false: status `held`. When the Result of that entry is on screen it becomes result "refused" with the line `Not sent: <reason>`, and the screen adds a second line, `Kept in Case, Last 5 entries`, for as long as the entry is held. An open held screen of that entry stays (its reason may change).
- `ack` with ok true: status `saved`, as today, also for an entry that was held, and `error` is cleared. When the held screen of that entry is open, it becomes the Result of that entry: result "saved", its line and clock, `until_ms` = now + RESULT_MS, no arm.
- `ack` with ok false for an entry whose Cancel screen is open: that screen becomes the held screen, so a press cannot remove the only copy.
- Last keeps its cursor on the same entry when an answer or a menu changes its rows. When the entry has left the list, the cursor goes to the nearest row that is left.
- `initial(menu, { tzMin, seq, done })`: optional `done`, so a host can put back the entries that are still on the knob after a restart.
- Last: first every held entry that is not undone (newest first, any case, no limit), then the entries of the case on screen that stand (not held, not undone), at most 5. Every row is `<clock> <line>`. A held row is marked `held` and drawn in amber, because extra words would push the drug name off the round screen. With n held entries the title is `Last entries · <n> not sent`, and the hint on a held row is `not sent · press: open`.
- The row that opens it in the Case section: `Last 5 entries`, and with n held entries `Last 5 entries · <n> not sent`.
- New mode `{ kind: "held"; seq: number; arm?: number | null }`. A press or a tap on a held row of Last opens it, also when there is no active case.
  - Screen: title "Not sent". value: `<clock> <line>`, a line break, `Reason: <reason>`, and when the label is known a line break and `Case: <label>`. hint "press: back · hold: remove". buttons `[{ id: "undo", label: "Remove" }, { id: "keep", label: "Back" }]`. After the first tap on Remove its label is "Remove, sure?". ring null.
  - Knob: hold removes. Press and turn go back to Last. A press never removes, because this may be the only copy of the entry.
  - Touch: the button "undo" twice within ARM_MS removes. "keep" goes back. Swipe right goes back. A touch hold, other swipes and a tap elsewhere do nothing. A tick ends the arm, as on a Result.
  - Remove: that Done gets `undone: true`, the mode becomes Last with i 0, and the effect is `{ undo: seq }`. The host deletes its own copy by itself only when it is certain that the server does not have the entry (3.4, F4). Else it keeps the undo until the next answer and sends it after an ok.
  - A new menu and `no_case` leave this mode as it is.
- Hint fix: on a single entry in a list the hint is `press: open · hold: time`. A press there opens Confirm, it does not store.
- Rewrite the header comment (firmware rule 1) for all this. Every switch over the modes (`src/app/knob-sim/cursor.ts`, `sim.tsx`, tests) handles `held` like `cancel`: for the mirror it is the Case section's list with item null.

### 1.4 src/lib/knob/transport.ts and the simulator
- `EntryRequest` gets `off` (minutes). The direct transport sends `made` = t + off, or the real moment of the press when the simulator replays another day.
- An undo of an entry this transport never stored answers ok and calls nothing.
- The simulator shows the line breaks of `value`.

### 1.5 Tests (app)
Every rule above has a test. every-item.test.mjs sends every menu item of every technique through the gateway's field list and the real route, and compares the stored entry with the page's own. golden.json: the 11 knob and 13 touch sequences keep their inputs, moves and bodies.

## 2. Gateway (`knob-gateway/`, base 65987dd, already on the branch)
- `entry` may carry `off`: a whole number from 0 to 60. Absent is allowed. Anything else: "That is not an entry." and nothing is written.
- With `off`: `app.add` sends `made` = t + off (ISO) beside `ot`. Without `off`: no `made` is sent.
- The gateway no longer refuses an entry because its case is not the active one. After its duplicate checks it passes the entry to the app, and the app decides. A knob with no OT is still refused here with `case_closed`, and nothing reaches the app.
- The app's `case_closed` goes back to the knob as `error`, with no `retry`. The app's `record_signed` goes back unchanged when the message had `off`. Older knob software would print that word on its screen, so without `off` the error is "The record is signed, so nothing was stored."
- A resend of a stored entry with or without `off` is the same entry (`off` is not part of what makes an entry).
- After a refusal (409) the gateway reads the record once more before it says no, as it does after a lost reply: an earlier, slow send of the same entry may have been stored after the first look. Found: ok. The record cannot be read: `retry`.
- `route` is on the list of fields the gateway passes on. (Another fault since 26 Nov: drugs from the knob had no route on the record.)
- A cancel on a signed record is refused with a sentence that does not name the signer.
- Everything else stays: duplicate guard, reused numbers, the lost-reply re-read, limits, undo and its 10 s exception, cursor, status. When the app cannot answer, nothing is written and the knob gets `retry`.
- The log line of a stored entry gets `late: true` when the case this knob was last told is another one, or none. Make no extra request for it.
- README: the message table (no `cases`, add `off`, `record_signed`, `cursor`, `GET /status`, `ot` in `devices`), and R1 to R4 in plain words.
- `test/fake-app.ts` runs the app's own late rule (bundled), and has the app's rules for `made`, signed records and double entries. `e2e/device.mjs`, step 9: an entry made before the close and sent after it is stored; one made after the close is refused, also after the case is active again; a signed record answers `record_signed`.

## 3. Firmware (branch knob-fw/knob-late from 9f07869)
### 3.1 nav.h
The rules of nav.ts, rule for rule. Done status 3 means held, status 2 is gone. New mode HELD. A tool in tools/host runs the same random inputs (acks with every kind of error, menus of two cases, signed menus, no_case, ticks) through nav.ts and nav.h and compares the whole screen, the mode and the effect after every step.
### 3.2 queue.h
`push` and `put` write a temporary file outside /q and rename it over the entry, so a power cut never leaves an empty entry. An entry file may also hold `label`, `held: true` and `why`.
### 3.3 Holding and sending (net.h, with a pure header hold.h and host tests)
- Final refusal: the entry stays in flash with `held` and `why`. Red ring and log line only for the first refusal of that entry. When an undo is waiting for that number, delete the entry and the undo instead, and show nothing.
- Which entry goes next: the oldest that is not held. When there is none, the oldest held one that is due. A held entry never blocks another. A held entry becomes due: after each welcome, when the active case or its signed state changes, when a person opens its held screen, and every 10 minutes. Files of held entries are not opened to make this choice.
- The entry message carries `off`.
- An entry that gets `retry` 10 times in a row steps aside, so it cannot block the ones behind it. It is tried again once a minute and it is not held (its row stays as it is). Any other answer ends the count. A reply that never comes (20 s) and an `error` frame count as `retry`. Undo requests step aside in the same way.
- Entries with no known time ("unk"), a demo case or an unreadable file are never sent. "unk" ones are held with the reason "time unknown" and can be removed.
- After a restart the list on screen is built from flash: waiting entries as queued, held ones as held with their reason, and an entry with an undo waiting as undone.
- A held entry that a person removes: hidden at once. Its file is deleted when the server certainly does not have it (F4), else after the next answer. One log line.
### 3.4 Faults found while reading, fixed in the same build
- F1. The knob shows its clock in UTC (`nav::initial` gets 0 minutes). It must be India time, 330.
- F2. Before the first welcome after power-on the knob does not know the time, and it shows its running time as a clock. Show `--:--` until the time is known, then correct the row in Last and the Result on screen.
- F3. The clock is set only at the first welcome after power-on, so it drifts for as long as the knob stays on. Set it at every welcome when it is off by more than 1 s, and move every open time window with it (Result, notice, the armed second tap).
- F4. An undo before the reply came deletes the entry on the knob only, although the server may have stored it (reply lost, link dropped, restart). The knob deletes an entry by itself only when it is certain that the server does not have it: it was never sent, or the last word from the server in this power-on was a refusal and nothing was sent after that. Otherwise it keeps the entry, lets the resend get its answer, and then sends the undo.
- F5. Until its first link after power-on the knob shows a built-in practice menu. A press there shows "Queued" and flashes amber, although nothing is stored. It must show the refused Result with the line `Not sent: no link yet`, flash red, store nothing, send nothing and leave no row in Last.
- F6. On every list the "< Back" row covered the bottom of the section title.
### 3.5 The rest
cursor.h: HELD is sent like LAST and CANCEL. Version text: `knob-fw 1.1 2026-12-25`. The value of the held screen has line breaks and must fit above the buttons. A tool in tools/host draws the real screen code with LVGL 9.1.0 into PNG files, so the new screens can be looked at without the device. Settings, Wi-Fi, TLS, the network task, input and panel code stay as they are.

## 4. Not in this change
No new sign on the home screen (V: the only status there is the Wi-Fi icon). No change for tablets, apart from the pair (its own commit). No change to apply.ts, model.ts, risk.ts or the record's rules. A builder deploys nothing, touches no service and no device.
