# O24 REPORT: cutter v2.3 clock block (Builder, Sonnet 5.5, t4)

## 1. Commit
Branch orbox/o24-cutter-rate, sha 2a4b5161 (one commit on origin/main bffc52f7). Not pushed.

## 2. Gate lines
- pytest tests (tools/orbox-lab/orb2-cutter/o15, run serial, no xdist installed on t4): `5 passed in 283.40s (0:04:43)`
- `grep -rnE '/home/|/Users/|@orbox|100\.[0-9]+\.' tools/orbox-lab` -> empty (exit 1)
- `gitleaks dir tools/orbox-lab` -> `no leaks found` (exit 0; gitleaks exists on t4)
- The repo's npm gate (typecheck, build, check:silent) was not run: the change touches only tools/orbox-lab Python.

## 3. Files
- tools/orbox-lab/orb2-cutter/o15/cutter_v2.py (modified)
- tools/orbox-lab/orb2-cutter/o15/tests/test_clock.py (new)

## 4. What was built, and assumptions
- VERSION = o15-cutter-v2.3. RULE stays "v2.2" and plan_key is untouched, so same windows, bytes and sha for the same tape.
- manifest.json `clock`: samples_per_wall_s, ppm_vs_wall (2 dp), anchors [[sample_index, wall_ns]], method. Method is idx_least_squares (OLS slope of sample index on wall time over the anchors); idx_endpoints only if the window holds exactly 2 idx rows; clock is null if fewer than 2.
- Anchors: first row, last row, and the nearest row to every 60 s after the first row, from rows with wall_ns inside the window. sample_index = (byte_offset - byte_offset_start)/2.
- `check`: reads the exact frame count from the FLAC STREAMINFO (ffmpeg's time= only has 10 ms resolution = 160 frames, too coarse), compares with window x samples_per_wall_s, window taken from the manifest's window_*_utc. Tolerance is 2 frames per started hour (2 x ceil(hours)), so a window under 1 h gets 2, not less. Existing sha, bytes/32000 and activity checks kept. Output gains `clock_frames N window*sps X diff D tol T ok|BAD`.
- Tests: 6.0 ppm over a 2 h window (sps within 0.01 ppm of truth, every anchor within 1 ms of true wall time both raw and through the fitted line, check passes), 0 ppm (passes), and flac trimmed by 100 frames (check FAILs, with sha and bytes checks still passing so only the clock check objects). The tests drive the real write_package with sudo/ionice/nice stripped from the dd call, on a sparse zero tape.

## 5. Flags
- Packages cut before v2.3 have no clock block. `check` prints "clock block absent (pre-v2.3 package, not checked)" and does not fail them. `cut` on an unchanged plan says "unchanged ... nothing done" (RULE and plan_key are the same), so existing packages will NOT gain a clock block unless the lead forces a re-cut or the plan changes. Your call.
- The rate is the fit across all idx rows in the window. If a window holds a recorder gap (wall jumps without samples), the fit is distorted; the manifest `gaps` list is the guide. I did not exclude gaps from the fit; the order did not ask for it.
- window_start/end in the manifest are second-precision ISO. Windows from the cutter are whole seconds in practice, so check is exact; a fractional window would shift the expected frames by up to sps x 0.5 s.
- Tests take ~5 min serial (2 h of 16 kHz audio through ffmpeg three times); they are slow, not flaky. The 6 ppm case alone took 13 s on the first run and 77 s later, so t4 I/O is variable.
- xdist is not installed, so -n 4 was not used. Nothing in the tests needs it.
- Not verified on real ORB2 data (no access). The +6 ppm figure is from the order.
- .mex/AGENTS.md and ROUTER.md are unfilled templates; nothing to follow there. ~/.claude/CLAUDE.md has no section 6, so the seven parts above follow the order's list.

## 6. Manual steps
Lead: push the branch and open the PR. Decide whether to re-cut existing packages to gain the clock block. On ORB2 run `cutter_v2.py check` after the next cut and confirm the diff column is within tol.

## 7. Subagents
None.

# O24b (R18 fixes)
- Commit: 4934b406, one commit on 2a4b5161. Not pushed. Same 2 files.
- Tests: `12 passed in 53.28s` (serial).
- Scrub: home-path/address grep on tools/orbox-lab empty (exit 1); `gitleaks dir tools/orbox-lab` = no leaks found (exit 0).
- Done: (1) check expects sps x (window_end_ns - window_start_ns)/1e9, tolerance 8 + 2 x hours (float); new tests with 150 us jitter and irregular 4000-12000 sample chunks: correct 1 h and 3 h packages PASS at +6 and -6 ppm, 100 frames short FAILS. The "3 frames short" test is not present. (2) clock block stores window_start_ns/window_end_ns; check never reads the ISO strings; a +0.6 s fractional window PASSES. (3) "clock null (fewer than 2 idx rows in window)" vs "clock block absent (pre-v2.3 package, not checked)" by key presence. (4) test_two_rows_use_endpoints now has exactly 2 rows in window, asserts idx_endpoints and a correct sps; same-wall_ns rows give clock null, no crash (cutter guard on zero wall spread; two tests).
- Flags: the new jitter/fractional/null tests use a stub flac (valid STREAMINFO frame count only, ffdur stubbed) with the real clock_of and byte_at, to stay fast; the two real ffmpeg 2 h pipeline tests are kept. My first draft of the 2-row and same-wall tests passed vacuously (window given in ns instead of s, so clock was None); caught and fixed before commit. Still no real ORB2 data. Old-package/re-cut flag from the first report stands.
