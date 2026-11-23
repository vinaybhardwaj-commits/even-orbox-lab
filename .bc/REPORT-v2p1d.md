# REPORT v2p1d: third fix round (Builder), head 9770442 + this commit
Changed: src/lib/op-note/signer.ts, src/lib/case-history/calm.ts. Tests: .bc/scratch/signer-table.mjs, calm-table.mjs, calm-cmp.mjs.

## Changes
- T1 signer: reply words refused (me, myself, i, self, mine, yes, no, ok, okay, same, unknown, none, nil, not, na, n/a, not recorded, same as booked, as booked); "/" joining two names of 2+ letters refused (S/N, A/G pass); a one-token answer without a title refused ("Rao" -> Signed at, "Dr Rao" -> named).
- T4 signer: trailing degree (MS, MCh, MD, DNB, FRCS, MBBS, DA, DM) or role (Consultant, Surgeon, Registrar, Resident) stripped before the test and not shown.
- T3 calm: a dotted run is tested whole; kept as typed if its letters form a KEEP acronym or are 2-4 capital initials.
- T5 calm: Mac capital only for Mac + consonant + vowel (MacLeod, MacDonald, MacKenzie) or MacInt...; MACEDO -> Macedo, MACHADO -> Machado. WHO kept before "grade"/"classification".
- T2, T6 not done (P3). T7: counts below are from the files.

## Verify
1. tsc clean; eslint on the two files clean; `next build --webpack` passes; server on 127.0.0.1:43144 on a fresh cp -a of the store (notes7), stopped by PID, port closed.
2. signer-table.mjs: ALL 33 PASS (16 earlier + 17 new: Me, Myself, Yes, Unknown, Same as booked, Not Recorded, i, N/A, Dr Rao/Dr Iyer, Dr Rao/Iyer, S/N Iyer, Dr A.G. Rao, Rao, Dr Rao MS, Dr Rao Consultant, Dr Rao MS Consultant, Dr Rao MCh). Live Track A: typed "Me", Save -> "Signed at 23 Nov 2026 18:09" (header and Signature agree).
3. calm-table.mjs: ALL PASS (18 rows). T.T., B.P., I.V., I.C.U., 1 gm I.V., A.G. kept; MACEDO/MACHADO -> Macedo/Machado, MACLEOD/MACDONALD/MACKENZIE/MACINTYRE -> Mac+capital; McDonald, O'Brien, Al-Hassan unchanged; "WHO grade II" kept. calm-cmp.mjs: 11 earlier rows (MMA,left, PRBC-2 units, ASA II/III, Hb, mL, PACU, Class I, etc.) identical to head 9770442.
4. The 12 GETs (6 cases x doc/ai) are byte-identical (cmp) to ~/wt/demo-oref-v2p1c/.bc/scratch/new/. Lines altered by T3/T5: none. Handover (ho.mjs): craniotomy SAS 4/10, ASA 10/20; maxfac 4/10; knee 7/10, 15/20, 5/10, 1.2 %; lap 8/10, 4.0 %; FESS "Patient aged 10. Adult scores not applied."; track-a none. Unchanged.
Note: a second live probe ("Dr Rao MS" on Track A, same store) failed at open (no state key) and was not retried; the pure table covers that row.

Model that served this work: Claude Sonnet 5.5 (global.anthropic.claude-sonnet-5-5)
