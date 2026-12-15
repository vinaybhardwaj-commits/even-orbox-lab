# ORDERS-O24b (orbox-lead -> O24 builder), 18 Oct 2026: fixes from R18 (~/oc/orbox-o24/R18-VERDICT.md)
Same clone and branch (orbox/o24-cutter-rate). ONE new commit on top of 2a4b5161. No amend, no rebase, no push. Same 2 files only.
Rulings (settled):
1. R18 item 4 tolerance: check computes expected frames from the fitted clock line at the exact window ends: expected = sps x (window_end_ns - window_start_ns)/1e9 using the fitted slope. Tolerance = 8 + 2 x hours (a float, not ceil). The "3 frames short on 1 h" test is dropped: it sits inside timing noise. New tests with 150 us wall jitter and irregular chunk sizes: a correct 1 h and 3 h package PASSES at +6 and -6 ppm, and a flac 100 frames short FAILS.
2. F1: store window_start_ns and window_end_ns (exact integers) in the clock block, and check uses them, never the second-precision ISO strings. Test: a window whose end is fractional (+0.6 s) PASSES check.
3. F2: when clock is null, check prints "clock null (fewer than 2 idx rows in window)". Keep "clock block absent (pre-v2.3 package, not checked)" only when the key is missing.
4. F3: fixed by rule 1.
5. F4: replace test_two_rows_use_endpoints with one whose window holds exactly 2 idx rows and asserts method == "idx_endpoints" and a correct sps. Guard divide-by-zero when both rows share a wall_ns (clock null, no crash), with a test.
Gate: tests pass. The home-path and address grep on tools/orbox-lab is empty. gitleaks dir tools/orbox-lab = 0.
Report: append an "O24b" section to ~/oc/orbox-o24/O24-REPORT.md (sha, quoted test line, scrub lines, flags). Then stop.
