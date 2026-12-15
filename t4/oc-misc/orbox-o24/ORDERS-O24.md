# ORDERS-O24 (orbox-lead -> builder, Bedrock Sonnet 5.5 on t4), 18 Oct 2026: cutter v2.3, record the ORB2 clock rate in each case manifest

## Where you work
- Clone: ~/dev/ETA-orbox-o24 on t4, branch orbox/o24-cutter-rate (from origin/main bffc52f7). Edit only tools/orbox-lab/orb2-cutter/o15/cutter_v2.py and test files you add under tools/orbox-lab/orb2-cutter/o15/tests/.
- You have no access to ORB2. Build and test offline with synthetic data only.
- Do not push. Commit by exact file names. The lead pushes and opens the PR.

## Why (refuter R17 F1, 18 Oct)
The ORB2 capture clock runs about +6 ppm against the NTP wall clock in tape.idx. The cutter cuts by wall time (correct), so each flac holds the true tape samples and is longer than window x 16000 by up to 3,057 frames (191 ms over 8.7 h). Downstream tools must map a sample index to wall time through anchors, never window_start + n/16000.

## What to build (settled)
1. In manifest.json add a "clock" object for the media file:
   - samples_per_wall_s: (frames between the first and last idx row inside the window) / (their wall_ns difference in seconds), as a float.
   - ppm_vs_wall: (samples_per_wall_s / 16000 - 1) * 1e6, rounded to 0.01.
   - anchors: a list of [sample_index_in_flac, wall_ns] taken from the idx rows inside the window, one every 60 s (nearest row), plus the first and last row. sample_index is (row byte_offset - byte_offset_start) / 2.
   - method: "idx_least_squares" if you fit, or "idx_endpoints". Use least squares over the anchors and say which in the report.
2. The `check` subcommand also reports flac frames against window x samples_per_wall_s and passes when they agree within 2 frames per hour of window (FAIL otherwise). Keep the existing bytes/32000 check.
3. Bump VERSION to o15-cutter-v2.3. Nothing else in the cut rule changes: same windows, same bytes, same sha for the same tape.
4. Tests (pytest, at most -n 4): a synthetic idx and tape where the clock runs +6.0 ppm over 2 h. samples_per_wall_s is within 0.01 ppm of truth, the anchors map back to wall time within 1 ms, and check passes. Also at 0 ppm, and one where check must FAIL (flac trimmed by 100 frames).

## Gate
Tests green. grep -rnE '/home/|/Users/|@orbox|100\.[0-9]+\.' tools/orbox-lab is empty. gitleaks dir tools/orbox-lab = 0, if gitleaks exists on t4 (say if not). No real room id, case id or patient data in any file.

## Report
~/oc/orbox-o24/O24-REPORT.md, following the 7-part report in ~/.claude/CLAUDE.md section 6 (commit sha, gate lines quoted, files, assumptions, flags, manual steps, subagents). Print it too. Then stop.
