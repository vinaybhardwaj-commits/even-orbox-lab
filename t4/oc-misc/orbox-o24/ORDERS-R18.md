# ORDERS-R18 (orbox-lead -> refuter, Bedrock Opus 5.5 on t4), 18 Oct 2026: refute O24 (cutter v2.3 clock block)
You are the Refuter. You did not build this. Do not take the builder at its word.
- Your clone: ~/dev/ETA-orbox-r18, detached at the builder commit 2a4b5161 (parent origin/main bffc52f7). Contract: ~/oc/orbox-o24/ORDERS-O24.md. Builder report: ~/oc/orbox-o24/O24-REPORT.md.
- Run inside your own systemd scope (systemd-run --user --scope -p MemoryMax=4G) and kill only your own scope. No Docker.
Check, quoting evidence:
1. Diff vs bffc52f7 is exactly 2 files (cutter_v2.py, tests/test_clock.py). Nothing else moved.
2. The cut rule is unchanged: RULE, plan_key, window and byte logic are untouched. Show the diff hunks.
3. Re-run the tests yourself and quote the pass line.
4. Write your own probes (scratch, not in the repo): +6 ppm and -6 ppm over 3 h with non-periodic noise. samples_per_wall_s is within 0.01 ppm; anchors map to wall time within 1 ms; check passes. A flac 3 frames short on a 1 h window must FAIL (tol 2). A window with 1 idx row gives clock null without a crash.
5. Scrub: the home-path and address grep from ORDERS-O24 on tools/orbox-lab is empty, and gitleaks dir tools/orbox-lab = 0.
Lead rulings already made (not defects): old packages keep no clock block; gaps are not excluded from the fit for now.
Output: ~/oc/orbox-o24/R18-VERDICT.md, at most 30 lines, CONFIRMED or REFUTED per item, then flags. Then stop.
