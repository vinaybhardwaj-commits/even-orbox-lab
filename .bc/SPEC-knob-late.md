# SPEC knob-late: an entry that arrives after its case closed (25 Dec 2026, version 6)

Owner: OR Box Knob thread (orchestrator). Settled. A builder does not change a rule here. If a rule cannot work, stop and report it.
Version 3 takes in the first independent review of the app and the gateway: a short allowance next to another patient's case, turns for knob adds, the history written first, a second look before a refusal, and two screen rules.
Version 4 takes in the first independent review of the firmware: a refused cancel is told properly (1.3), the choice of what goes next (3.3), waiting cancels survive a power cut (3.2), the word `late` (1.5, 2), and the faults F7 to F14 (3.4).
Version 5 takes in the second review of the app: a message cannot be missed (1.3, the paragraph with that name), turns by case (1.2), and four more tests (1.6).
Version 6 corrects that paragraph after a third review: a hold counts from its beginning, the message names another patient's case, and Home speaks only when no hand is on the knob.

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
- `upper` is `end + MADE_SLACK_MS`, but never more than SWITCH_SLACK_MS after another case became active in this OT (after a direct switch: `end + SWITCH_SLACK_MS`). A press in those seconds may belong to the next patient. `lower` is the same at the start: `start - MADE_SLACK_MS`, but never more than SWITCH_SLACK_MS before another case ended. A line that cannot be read, or another case of which a line was lost, counts as another case right there. An end that lies after `start` (the clock of the server was put back in between) counts as `start`. A press of just now for the case on the table is always taken, whatever the history says.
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
- Knob adds to one case take turns, from the check for "already on the record" to the write. The knob sends an entry again when an answer is late, and two sends of one entry at the same moment would both pass the check. The turns are kept by case, so a file operation that never ends stops one case and not every knob. A case with nobody waiting leaves the list of turns.
- One press can hold a pair (neostigmine with glycopyrrolate). Its entries share one `from`. Only the same thing twice under one `from` is a double entry. (A fault since the merge of 26 Nov: the app refused every pair from the knob.)
- Knob voids, tablet adds, tablet voids and every other action stay exactly as they are.

### 1.3 src/lib/knob/nav.ts (the reference for the firmware)
- `Done` gets `label?: string`, the label of the case on screen at the press (`state.menu.case.label`). `Done.status`: `"closed"` becomes `"held"`, and `"refused"` goes away as a Done status, because every final refusal is held. `error` keeps the server's text.
- `RECORD_SIGNED = "record_signed"`. `reasonOf(error)`: `case_closed` gives "case closed", `record_signed` gives "record signed", any other text that is not empty gives that text, nothing gives "refused".
- `reasonOf` also replaces each run of control characters (line breaks, tabs) in the server's text by one space.
- `ack` with ok false: status `held`. When the Result of that entry is on screen it becomes result "refused": title `Not sent`, value `<clock> <line>`, a line break, `Kept in Case, Last 5 entries`, a line break, `Reason: <reason>`. The text comes from the entry's row in `done`, not from the mode. A refused Result with no such row (the host set it) shows the mode's own `line` under the same title. A Result that turns from queued or saved into refused gets a new `until_ms` = now + RESULT_MS. An open held screen of that entry stays (its reason may change).
- `ack` with ok true: status `saved`, as today, also for an entry that was held, and `error` is cleared. When the held screen of that entry is open, it becomes the Result of that entry: result "saved", its line and clock, `until_ms` = now + RESULT_MS, no arm.
- `ack` with ok false for an entry whose Cancel screen is open: that screen becomes the held screen, so a press cannot remove the only copy. The held mode then gets `since` = now (see "A message cannot be missed").
- Last keeps its cursor on the same entry when an answer (of an entry or of a cancel) or a menu changes its rows. When the entry has left the list, the cursor goes to the nearest row that is left.
- `initial(menu, { tzMin, seq, done })`: optional `done`, so a host can put back the entries that are still on the knob after a restart.
- A refused cancel. `undo_ack` with ok true removes the row of an entry that is undone from `done`, and also a row with `stands` that is not held (the cancel went out twice, the first answer was a refusal and the second an ok). `undo_ack` with ok false on an entry that is undone: `undone` false, and (unless the entry is held) `stands` = `reasonOf(error)`: the entry stands in the record although a person cancelled it. It changes no screen by itself. The old red "Not undone" Result, and `undo` in the result mode, are gone.
- An entry "needs a look" when it is not undone and is held or has `stands`.
- Last: first every entry that needs a look (newest first, any case, no limit), then the other entries of the case on screen that are not undone, at most 5. Every row is `<clock> <line>`. A row that needs a look is marked `held` in the screen item and drawn in amber, because extra words would push the drug name off the round screen.
  Title `Last entries`, and with n rows that need a look `Last entries · <n> <word>`. The word is `not sent` when all n are held, `not undone` when none is held, else `to check`. The row that opens it in the Case section: `Last 5 entries`, with the same ending.
  Hint: on a held row `not sent · press: open`, on a row with `stands` `not undone · press: open`, on a queued row `waiting · press: choose`, else `press: choose · hold: leave`.
- `notice` gets an optional `body`. With a body it is red, its hint is `press: leave`, and its value is the body. It stays RESULT_MS (10 s), or longer when Home showed it (see "A message cannot be missed"). Any input of the hands leaves it, after READ_MS. `noticeOf(entry)`:
  held: text `Not sent`, body `<clock> <line>`, line break, `Kept in Case, Last 5 entries`, line break, `Reason: <reason>`.
  stands: text `Not undone`, body `<clock> <line>`, line break, `Reason: <stands>`, and when the label is known a line break and `Case: <label>`.
- A press or a tap on a row with `stands` (also with no active case) shows its notice, removes `stands` and `told` from the row, and gives the effect `{ seen: seq }`. The row is an ordinary one from then on.
- Home tells by itself, once. `told` on a row says that the knob has shown it. On a tick with the mode `home`, when no hand is on the knob (rule c below): when rows that need a look are not `told`, mark them all told and show one notice: `noticeOf` for one row, and for n rows text `<n> entries to check`, body `See Case, Last 5 entries`. No other screen is replaced by a refusal, because a person may be in the middle of something there (rule d below is the one exception).
  Then Home comes back with the cursor where it was.
  `told` is set when a refusal arrives while the Result, the held screen or the Cancel screen of that entry is open, and when a held row is opened. A repeated refusal keeps it. An ok removes it. A new `stands` starts without it.
- `done` does not grow for as long as the knob is on. After a store, only the newest 60 entries that are saved, not undone and without `stands` stay. Every other row stays.
- A message cannot be missed (version 6).
  Hands. An input of the hands is every input but a tick and the host's events. `State.hand?: number` is the time of the last one, also of one that did nothing. `READ_MS = 1000`, `QUIET_MS = 1500`, `IDLE_MS = 60000`.
  a. For READ_MS after it came up, a message takes no input of the hands: a notice of any kind, a refused Result, and a held screen with `since`. Such an input was on its way for the screen before. An input counts from its beginning: a `hold` or `touchHold` began HOLD_MS before its event. The start of a message is `until_ms - RESULT_MS` for a Result and for a notice with a body, `until_ms - NOTICE_MS` for a notice without one, and `since` for the held screen. When now lies before that start, the clock was put back, and nothing is ignored. Ticks and the host's events work as always.
  b. What Home tells by itself (a notice with `i`) and a refused Result stand until a hand touches the knob. A tick at or after `until_ms` only sets `calm: true` on the mode: the red ring goes (`ring: null`) and the words stay. The hands do the same before and after `until_ms`.
  c. Home tells only when no hand touched the knob for QUIET_MS (or when `hand` is not set, or lies in the future). So a message does not come up under a hand that is on its way to a new dose, and refusals that come one after the other are told together.
  d. A knob that was left on a list tells too. On a tick, when a row that needs a look is not `told`, `now - hand` is IDLE_MS or more (so not when `hand` lies in the future or is not set), and the mode is a list, Last or held: the mode is Home with the cursor on `sec`, and the next tick tells.
     Confirm, Offset and Cancel stay as they are, however long: they are something the person has begun and not finished, and an empty Home would look as if it had been done. A held screen with `since` that no hand has touched after its first READ_MS (`hand` not set, or earlier than `since` + READ_MS) is a message and stays, as in b.
  e. A message names the case when it is another one. `noticeOf` for a held row: when the row's `caseId` is not the case on screen (or there is no active case) and its label is known, the second line is `Case: <label>` in place of `Kept in Case, Last 5 entries`. A person must not take it for the patient on the table and enter the dose there. The refused Result takes its words from the row at each drawing, so it follows by itself.
  f. A notice with `i` is out of date when an answer (`ack` or `undo_ack`) leaves fewer rows that need a look, and when the case on screen becomes another one or none (`menu`, `no_case`). Then every row that needs a look loses `told`, and the mode is Home with the cursor on `i`. The next tick tells what is left, in the right words.
  g. A hold on a refused Result opens the held screen of that entry when its row is still held (there a hold removes it), else it goes Home. The person held the knob to undo; going Home would look as if that had worked.
  h. A refused Result whose entry is stored after all becomes "saved" with a new `until_ms` = now + RESULT_MS and without `calm`. A repeated refusal changes nothing in the mode; the words come from the row.
- New mode `{ kind: "held"; seq: number; arm?: number | null; since?: number }`. A press or a tap on a held row of Last opens it, also when there is no active case.
  - Screen: title "Not sent". value: `<clock> <line>`, a line break, `Reason: <reason>`, and when the label is known a line break and `Case: <label>`. hint "press: back · hold: remove". buttons `[{ id: "undo", label: "Remove" }, { id: "keep", label: "Back" }]`. After the first tap on Remove its label is "Remove, sure?". ring null.
  - Knob: hold removes. Press and turn go back to Last. A press never removes, because this may be the only copy of the entry.
  - Touch: the button "undo" twice within ARM_MS removes. "keep" goes back. Swipe right goes back. A touch hold, other swipes and a tap elsewhere do nothing. A tick ends the arm, as on a Result.
  - Remove: that Done gets `undone: true`, the mode becomes Last with i 0, and the effect is `{ undo: seq }`. The host deletes its own copy by itself only when it is certain that the server does not have the entry (3.4, F4), and then answers `undo_ack` ok itself. Else it keeps the undo until the next answer and sends it after an ok.
  - A new menu and `no_case` leave this mode as it is.
- Hint fix: on a single entry in a list the hint is `press: open · hold: time`. A press there opens Confirm, it does not store.
- Rewrite the header comment (firmware rule 1) for all this. Every switch over the modes (`src/app/knob-sim/cursor.ts`, `sim.tsx`, tests) handles `held` like `cancel`: for the mirror it is the Case section's list with item null.

### 1.4 src/lib/knob/transport.ts and the simulator
- `EntryRequest` gets `off` (minutes). The direct transport sends `made` = t + off, or the real moment of the press when the simulator replays another day.
- An undo of an entry this transport never stored answers ok and calls nothing.
- The simulator shows the line breaks of `value`.

### 1.5 The word `late`
The answer of `GET /api/anaes-record/knob-menu` gets `late: true` beside the menu's own fields (added in the route, not in buildMenu, so the baked menus do not change). It says that this app judges an entry by the moment of its press.

### 1.6 Tests (app)
Every rule above has a test. every-item.test.mjs sends every menu item of every technique through the gateway's field list and the real route, and compares the stored entry with the page's own. golden.json: the 11 knob and 13 touch sequences keep their inputs, moves and bodies.
Four more, for faults that a planted change showed nobody would catch: a question to `madeWhileActive` that fails does not block the next one or the next `setActive`; an interval whose end is before its start is dropped; the gateway answers rightly when half of a pair is on the record; and when, after a 409, the record holds another entry under the same number.

## 2. Gateway (`knob-gateway/`, base 65987dd, already on the branch)
- `entry` may carry `off`: a whole number from 0 to 60. Absent is allowed. Anything else: "That is not an entry." and nothing is written.
- With `off`: `app.add` sends `made` = t + off (ISO) beside `ot`. Without `off`: no `made` is sent.
- The gateway no longer refuses an entry because its case is not the active one. After its duplicate checks it passes the entry to the app, and the app decides. A knob with no OT is still refused here with `case_closed`, and nothing reaches the app.
- The app's `case_closed` goes back to the knob as `error`, with no `retry`. The app's `record_signed` goes back unchanged when the message had `off`. Older knob software would print that word on its screen, so without `off` the error is "The record is signed, so nothing was stored."
- A resend of a stored entry with or without `off` is the same entry (`off` is not part of what makes an entry).
- After a refusal (409) the gateway reads the record once more before it says no, as it does after a lost reply: an earlier, slow send of the same entry may have been stored after the first look. Found: ok. The record cannot be read: `retry`.
- The `menu` message of the gateway carries `late: true` beside `menu` when the app's menu answer has `late: true`. The knob sends a refused entry again only after it has seen that word on the same link. So a new knob does nothing risky with an older app or an older gateway, whatever the order of release or of a way back.
- An answer to the knob's `menu` request (`menu` or `no_case`, not a push) carries `now`, the time of the gateway (F14).
- `route` is on the list of fields the gateway passes on. (Another fault since 26 Nov: drugs from the knob had no route on the record.)
- A cancel on a signed record is refused with a sentence that does not name the signer.
- A cancel first looks at the record. When the record shows the entry (by its ids or by the knob's number) and every part of it is cancelled, the answer is ok and nothing is written, also when the case is closed or signed: an earlier cancel worked and its answer may have been lost. A record that does not show the entry at all proves nothing, because the store may be empty by mistake: then the active case is asked first, and a closed case gives `case_closed`. The record cannot be read: `retry`.
- Everything else stays: duplicate guard, reused numbers, the lost-reply re-read, limits, undo and its 10 s exception, cursor, status. When the app cannot answer, nothing is written and the knob gets `retry`.
- The log line of a stored entry gets `late: true` when the case this knob was last told is another one, or none. Make no extra request for it.
- README: the message table (no `cases`, add `off`, `record_signed`, `cursor`, `GET /status`, `ot` in `devices`), and R1 to R4 in plain words. It also says that the gateway and the app run on one machine: the history of the active case has the app's clock, and the knob's clock comes from the gateway.
- `test/fake-app.ts` runs the app's own late rule (bundled), and has the app's rules for `made`, signed records and double entries. `e2e/device.mjs`, step 9: an entry made before the close and sent after it is stored; one made after the close is refused, also after the case is active again; a signed record answers `record_signed`.

## 3. Firmware (branch knob-fw/knob-late from 9f07869)
### 3.1 nav.h
The rules of nav.ts, rule for rule. Done status 3 means held, status 2 is gone. New mode HELD. A tool in tools/host runs the same random inputs (acks with every kind of error, menus of two cases, signed menus, no_case, ticks) through nav.ts and nav.h and compares the whole screen, the mode and the effect after every step.
### 3.2 queue.h
`push` and `put` write a temporary file outside /q, check its size and rename it over the entry, so a power cut never leaves an empty entry. An entry file may also hold `label`, `held: true` and `why`.
Cancels that wait are kept in the same way in `/undos.json`, one object each: `seq`, `clock`, `line`, `label`, `caseId`, and `no` (the reason) once the server has refused it. A refused one stays in the file until the effect `seen`, also through a restart. When the file cannot be written, the knob tries again every 5 s until it can. The older `/undo.json` (a list of numbers) is read once at boot, merged and moved out of the way only after the new file is safe. Its cancels have no name: line `An entry`, clock `--:--`.
### 3.3 Holding and sending (net.h, with a pure header hold.h and host tests)
- Final refusal: the entry stays in flash with `held` and `why`. Red ring and log line only for the first refusal of that entry. When an undo is waiting for that number, delete the entry and the undo instead, and show nothing.
- What goes next (hold.h, from RAM, no file is opened to choose). Every entry and every cancel has a count of failed tries in a row: `retry`, no reply in 20 s, or an `error` frame.
  A. cancels whose entry has left the queue, and entries that are not held, with fewer than 10 failed tries: the fewest failed tries first, then cancels before entries, then the oldest.
  B. held entries that are due, only after the word `late` on this link, with fewer than 10 failed tries: the fewest failed tries first, then the oldest.
  Then the request for a menu, when one is due.
  C. what has 10 failed tries or more, once a minute each: the one whose minute ended first.
  So an entry that fails can never hold up a new dose, and a cancel is not behind a long queue (a closed case takes a cancel only within 10 s of the store).
  A held entry becomes due: after each welcome, when the active case or its signed state changes, when a person opens its held screen, and every 10 minutes.
- The entry message carries `off`.
- Any answer other than those three ends the count. A frame that the socket does not take is no try at all: nothing waits for its reply, and the entry does not count as sent.
- Entries with no known time ("unk"), a demo case or an unreadable file are never sent. "unk" ones are held with the reason "time unknown" and can be removed.
- After a restart the list on screen is built from flash: waiting entries as queued, held ones as held with their reason, and an entry with an undo waiting as undone. A cancel whose entry has left the queue gives a row too: undone while it waits, with `stands` once refused. All rows start without `told`, so the knob says once after each start how many entries need a look.
- A held entry that a person removes: hidden at once. Its file is deleted when the server certainly does not have it (F4), else after the next answer. One log line.
### 3.4 Faults found while reading, fixed in the same build
- F1. The knob shows its clock in UTC (`nav::initial` gets 0 minutes). It must be India time, 330.
- F2. Before the first welcome after power-on the knob does not know the time, and it shows its running time as a clock. Show `--:--` until the time is known, then correct the row in Last and the Result on screen.
- F3. The clock is set only at the first welcome after power-on, so it drifts for as long as the knob stays on. Set it at every welcome when it is off by more than 1 s, and move every open time window with it (Result, notice, the armed second tap).
- F4. An undo before the reply came deletes the entry on the knob only, although the server may have stored it (reply lost, link dropped, restart). The knob deletes an entry by itself only when it is certain that the server does not have it: it was never sent, or the last word from the server in this power-on was a refusal and nothing was sent after that. Otherwise it keeps the entry, lets the resend get its answer, and then sends the undo.
- F5. Until its first link after power-on the knob shows a built-in practice menu. A press there shows "Queued" and flashes amber, although nothing is stored. It must show the refused Result with the line `No link yet. Nothing was stored.`, flash red, store nothing, send nothing and leave no row in Last.
- F6. On every list the "< Back" row covered the bottom of the section title.
- F7. Frames that wait in the event ring from an old connection were used after the next one (a `welcome` from before an outage set the clock back by the length of the outage). Empty the ring while no connection is wanted, and take frames only while the socket is up.
- F8. When the flash or the number counter cannot be written, the entry is not kept: no row in Last, and the refused Result says `The knob could not keep it. Enter it again.` When the file of an undone entry cannot be deleted, the cancel is queued, so the entry cannot come back.
- F9. After 49.7 days without a restart the pause after a `retry` lasted for weeks. The pause is a flag and a start time (`now - since < 3000`). The time of the next menu request is compared by signed difference.
- F10. An entry file that cannot be read is shown as held: line `An entry that cannot be read`, clock `--:--`, reason `cannot be read`. It is never sent. Remove deletes the file and asks nobody: such a file was cut short while it was written for the first time, and nobody can tell what a cancel would hit.
- F11. Unknown-time entries are counted only for `net status`, not after every answer (that opened every file).
- F12. The mirror showed "saved" for a refused Result (cursor.h). It is "home", as in cursor.ts.
- F13. The "Cancel entry" button was dark red. It gets the colour of Undo. Red stays for the Wi-Fi icon and for the ring of a refusal.
- F14. The clock on a link that stays up. The knob asks for the menu every 30 s, and the answer carries `now`. The gateway read it between the moment the knob asked and the moment the answer came. So the true difference between the server's time and the knob's running time lies from `now` minus the running time at the answer to `now` minus the running time at the request. When the knob's difference is outside that range by more than 1 s, it moves to the nearer end, and every open window moves with it (F3). A `welcome` is used in the same way, from the moment the `hello` went out. The range starts at the oldest request that still waits for an answer on this link, because after 20 s without an answer the knob asks again and the first answer may still come. A message with no `now`, or that answers no request of the knob, changes nothing. A late answer gives a wide range, so a slow network never moves the clock.
### 3.5 The rest
cursor.h: HELD is sent like LAST and CANCEL, and a notice with a body like Home. Version text: `knob-fw 1.1 2026-12-25`. Values with line breaks have at most three lines: the first is never cut, the last is cut first, then the middle one, and the words before `: ` always stay. They fit above the buttons or the hint and on the glass. A tool in tools/host draws the real screen code with LVGL 9.1.0 into PNG files, so the new screens can be looked at without the device. Settings, Wi-Fi, TLS, the network task, input and panel code stay as they are.

## 4. Not in this change
No new sign on the home screen (V: the only status there is the Wi-Fi icon). No change for tablets, apart from the pair (its own commit). No change to apply.ts, model.ts, risk.ts or the record's rules. A builder deploys nothing, touches no service and no device.
