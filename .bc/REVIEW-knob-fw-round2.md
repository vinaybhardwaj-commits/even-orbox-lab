# Review of knob-fw-late, round 2

As the coordinator pasted it.

GO for cc6f9d5. No blocker. Two SHOULD FIX, one in the code and one in the tests.
F1, SHOULD FIX, reproduced (net.h:227, hold.h:97). The ok arrives, the file can be neither deleted nor read, the person cancels the saved row. The row goes, the server is not asked, the entry stands and nobody is told (1,601 of 8,192 orders of events). Fix: both lines of step 1.1 and 1.2 together. Only orders with a restart before the cancel remain, which is the F10 decision.
F2, SHOULD FIX, tests. A copy with seven faults at once passes run.sh (the seven above). The simulation reports 1,630 of 2,000 runs of that copy.
Q1, Book::stored: right in every order while the file can be read. All 65,536 orders of 5 events (cancel, restart, flash works again, link off or on, 3 s, lost answer, second dose), before and after the ok: nothing lost, blocked or sent for ever. NOTE: if the file stays after the cancel's ok, a restart brings the entry back as an ordinary saved row, though it is cancelled (7,838 orders). Accepted.
Q2, the standing message: no harm. In 60 minutes one redraw and no LED. The network task code is the same as in 9f07869. NOTE: cursor.h:57, step 2.
Q3, directed cases 2 to 5: none is SHOULD FIX. Case 2 only with a menu stored by `menu load`; cases 4 and 5: 12 unanswered entries hold back the menu request for 40 minutes, with the fix 4 minutes, and a new dose still waits at most 20.1 s (100,000 runs).
Simulation, cc6f9d5: 200,000 random runs, plus 67,173 with a power cut at each of 64,173 flash changes. Never seen: an entry vanished, stored twice or blocked; a cancelled entry standing with nobody told. Longest wait of a new dose: 20.1 s.
Accepted notes: a power cut between two flash changes of a refused undone entry gives a false "Not undone" (11 runs); two menu answers that are both over 20 s late move the clock by about 9 s until the next quick answer (8 runs); after a step of the server's clock the app can take an entry for the case before (213 runs); a cancel that the flash cannot take is lost if the power then fails.
Screen, real timing (9,000 runs): 16 of 32,556 messages counted as told after under 1 s (d0785f9: 4,812 of 32,544 after under 0.25 s). A person who looks never stored a wrong entry (42,021 doses).
Going back to 9f07869 or ff256e3: held entries are deleted without a word, undone entries that wait get stored, waiting cancels stay unsent. Rule for people: link first, `net status` must show queue=0 and undo_ops=0, and write down what is held.
Memory and time: with 100 held entries an ok opens 1 file (100 in round 1). 52 days without a restart: clock right, lists small. No memory errors in 4,000 checked runs.
Mutations: 72. The seven that matter are in F2; the other 12 survivors change order, double safety or comfort.
Not checked: the device, real flash, the real gateway process, a finger resting on the glass.
