# Review of the knob firmware, round 1 (independent Opus reviewer, 25 Dec 2026, on 4a6899b = b0411d9's knob/ files)

Verdict: NO GO. Two blockers, both small changes. The core holds: in 140,000 random runs no entry vanished, was shown as saved without being stored, or was stored twice.

## Findings
B1 BLOCKER. A power cut while undo.json is written loses every waiting undo. The entries stand in the record and nobody is told.
- Steps: store A and B (both saved); gateway not reachable; cancel A in Last; cancel B, power fails after 1 more flash change; restart, link. A stands, no "Not undone". Same when the answer to the first of two undos rewrites the file.
- net.h:142-146 opens the file with "w". Reproduced. The window is milliseconds per undo. A failed write (flash full) ends the same way.
- Fix: temporary file and rename, as in put(). Wrong endings fell from 59 in 100,000 runs to 28 in 300,000 (the traces read are N2).
B2 BLOCKER. New entries are blocked for good behind 4 entries that never get an answer (20 s each), or 19 that only get `retry` (3 s each).
- They fill the minute, so the oldest always go first. A new dose was not sent in 24 simulated hours; undos and held entries come later still. The screen says "Queued".
- hold.h:81, net.h:310 and 389. Reproduced. A likely trigger is one case whose record the app cannot read. The older software blocked behind 1 such entry.
- Fix (not run): in next(), take an entry or undo that has stepped aside (retries at RETRY_LIMIT) only when nothing else waits.
S1. "Not undone" is too weak now that F4 lets the refusal come long after the undo.
- It does not name the entry (nav.h:285, net.h:322). Two refusals 260 ms apart look like one. It lasts 10 s, and any input removes it.
- After case_closed the entry is not in Last either, because its case is not on screen (nav.h:127). Only /log.txt keeps a trace.
- It replaces an open Confirm: in 3 of 10 timed tries the press that should store a dose only left "Not undone". Reproduced.
- Fix: put clock and line into the text; do not replace Confirm or Offset; keep the row in Last until a person opens it.
S2. An undo waits behind all queued entries (hold.h:81-82), but a closed case allows it only within 10 s of the store.
- Reproduced: with 40 entries waiting the undo is refused, with 20 it works (30 ms replies). Fix (not run): undos first.
S3 (new with F3). An old `welcome` can set the clock back.
- The event ring is not read while Wi-Fi is down, so a welcome from the last loop pass before the drop is used after the next join (net.h:633, 644-647, 248).
- Reproduced with forced timing: 30 min outage, gateway still away, press: the server stored it 30.3 min early. Fix: empty rxr before `wsWant = true`.
S4. When the flash write fails, the screen says "Kept in Case, Last 5 entries", but the entry is only in RAM (net.h:440, nav.h:665-667).
- It is not sent although the link is up, and it is gone after a restart. Reproduced. Fix: drop the row as F5 does, so that "Kept" is not shown.
- Also net.h:166 ignores a failed Q.remove: the undone entry is then sent and stands. Fix: on false, queue the undo.
S5 (old). After 49.7 days without a restart `now < holdUntil` (net.h:392) blocks all sending for as long as the uptime of the last `retry`. Fix: a flag plus `now - since < 3000`.
S6 (order of release). With the older app, a held entry is sent again when its old case becomes active, and is stored there. That breaks R1. Fix: app and gateway go live before the knob, and are not rolled back alone.
N1. Going back to the older software: at the first link it sends each held entry once more, and deletes it for good if refused. Write the held list down first.
N2. A refusal is not final if the app decides an older copy of the same entry later. Needs server answers out of order.
N3. Files written by the older software work, except an empty file (old power cut): it is never shown (net.h:133, 409). Fix: show it as held, "cannot be read".
N4. Each stored dose opens every file on flash in one loop pass (countUnknown, net.h:305), only for `net status`. Fix: drop these calls.
- Files opened with 0 / 10 / 100 held: ack ok 0 / 10 / 100; first welcome 0 / 20 / 200 in one pass; start 0 / 50 / 500; idle 0. First refusal: 2 opens, 5 changes.
N5. The cursor in Last is a position, so rows move under it: 140 times in 100,000 runs another row opened than aimed at. Fix: keep the cursor on the same number.
N6. A line break in a server sentence defeats the cutting (knob.ino:432). Fix: replace control characters. "Cancel entry" is dark red (knob.ino:350, old) against the colour rule. On the 240 px panel (not in use) held text covers buttons.
N7. ns.done never shrinks (about 250 bytes per press). A late `retry` leaves a number in aside_ (harmless).

## Held up
- The network task never touches ns, book, Q or undoOps. No reference into a changing vector. Address and undefined-behaviour checkers clean in 14,000 runs.
- Wi-Fi, TLS, network task, encoder, touch and panel code: unchanged in the diff. Loading the undo list moved from net::begin() to before nav starts.
- Drawing, 360 px: 6,000 random screens; the held screen never left the glass or covered a button.

## Mutations: 46, 24 survive the shipped tests
- Worst: `off` always sent as 0; the number counter not written before the entry (a reused number can be answered "ok dup").
- net.h: offset not taken off the press time; offset added for entries without a time; finished undo stays in undo.json; refused undo not shown; its row not back; no red ring or log for it; failed write not marked never; ok leaves the entry in the book; no 3 s wait after retry; old `unk` not held; demo files sent; a frame the socket refused counts as sent; unreadable file counts as never sent.
- queue.h: no size check after close; short write accepted; RAM list drops an entry that could not be removed.
- knob.ino, which no test runs apart from the drawing: feed() without undoReq; without heldOpened; setup() without loadState; without restoreDone; clock in UTC; held rows not amber.

## Not checked
- The fixes other than B1. Whether the simulation notices planted faults. Whether decimal doses keep their text over rewrites, beyond 0.2 and 12.5 mg.
- The gateway's answer to an undo of an entry it does not have. Anything on the device: flash times, stack, heap.
