# Reviews of the app and gateway part of knob-late (25 and 26 Dec 2026)

By one independent reviewer (Opus), who built none of it. His programs are on branch `review/knob-late-app`, folder `.bc/review/`. These are his results in short, in the order of the versions.

## Round 1, the first build: NO GO
A press in the first 15 s after a direct switch of cases could get into the case of the patient before. Two sends of one entry at the same moment could both be stored. The case was changed before the history was written. The gateway did not look again after a refusal. Fixed in a987ba9 to 48b90b7 (spec version 3).

## Round 2, 48b90b7: one blocker, fixed in 2c999d7 and 8c11ebf
When the server's clock was put back between two cases, the next case was locked out. Also: a clock put forward while the knob is linked stayed wrong on the knob.

## 8c11ebf: GO, three SHOULD FIX, all taken
1. A refusal could pass unseen: an input that was already on its way wiped the message away after 40 to 60 ms, and it was then never told again. When nobody looked for 10 s it was gone too.
2. A hold on a refused Result went Home, exactly as an undo does.
3. All knob adds shared one turn, so one file operation that never ends stopped every knob. Now turns by case.
Also taken: a cancel that is answered twice, four missing tests, the README sentence about one machine.
Accepted as they are:
- If the server's clock was wrong while a knob was off line, a press from another patient's time can be stored (reproduced with the clock 2 h ahead at the switch and then put back).
- For up to 30 s after the clock steps forward, a press for a case that has just started is refused for good.
- After a history line that was cut short, late entries for that time of the case are refused for good.
- Older knob software only: a first send still on its way can land after its resend got a final no (2 of 6,021 presses).
- A press time in the future is taken for the case on the table.

Numbers: oracle 720,216 presses, 0 differences from the rule. Undamaged history and a known press time: 0 of 480,163 in a wrong record. 44 stalls in real time and 300 double adds: none doubled. Race 9,584 presses, chaos 6,021 presses. 80 planted faults, 76 caught, the other four got tests.

## 890152e (spec version 5): held back
- A hold that meant "back" on the Cancel screen could remove the only copy of an entry that was refused in that moment.
- The standing message did not say that the entry belonged to another patient.
- With the clock put back, the held screen took no input for as long as the step.
- On the first text of version 6: a Confirm must not go Home by itself (it is begun and not finished), and a held screen that nobody has touched is a message and stays.

## 7800c1d (spec version 6): GO
No open fault. 8 million random steps through the screens with a model of his own, 0 differences. With 2 to 20 refusals in a row, Drugs opens after 1.5 s and 4 presses (version 5: up to 9.9 s and 25 presses). Turns on the built app: 700 pairs of equal adds and 300 double adds, 0 doubled, 0 lost. 63 planted faults in the changed lines, 59 caught; one of the other four has a test now (92cfdf1), three do no harm.

## 629e94e, the gateway's answer to a cancel: NO GO, fixed in f286dbf with his patch
A cancel got `ok` when the entry was not on the record at all. An empty store (its folder gone, a wrong setting) or a record that was started over could then give a false ok, and nobody would notice. Now only a record that shows the entry with every part cancelled proves it. On the real app and gateway 26 of 26 checks are right with the patch (629e94e: 23).

## Not checked by anyone
The device, real Wi-Fi, real disk faults, the app and the gateway on two machines.
