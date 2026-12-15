# ORDERS-R18b (orbox-lead -> R18 refuter), 18 Oct 2026: re-refute O24b (4934b406)
Your verdict ~/oc/orbox-o24/R18-VERDICT.md refuted item 4 plus F1-F4. The fixes are in builder commit 4934b406 (order ~/oc/orbox-o24/ORDERS-O24b.md, report section "O24b" in ~/oc/orbox-o24/O24-REPORT.md).
In ~/dev/ETA-orbox-r18: git fetch ~/dev/ETA-orbox-o24 orbox/o24-cutter-rate and check out 4934b406 detached. Same scope rule.
1. Diff 2a4b5161..4934b406 touches only the same 2 files, and RULE/plan_key/window/byte logic still have no hunks.
2. Re-run your own R18 probes against the new code, unchanged except for the new tolerance rule (8 + 2 x hours): +-6 ppm at 150 us jitter passes, 100 frames short fails, a +0.6 s fractional window passes, 1 or 0 rows and same-wall_ns rows give clock null without a crash, and the null message is right.
3. The builder says the new tests use a stub flac. Confirm that at least one real ffmpeg pipeline test still runs and passes, and that the stubs cannot hide a check-side bug (the check reads STREAMINFO the same way for real flacs).
4. Tests pass, the scrub grep is empty, gitleaks = 0.
Append "R18b" to ~/oc/orbox-o24/R18-VERDICT.md: CONFIRMED or REFUTED per item. Then stop.
