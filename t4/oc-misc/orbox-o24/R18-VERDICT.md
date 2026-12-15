# R18 VERDICT: O24 cutter v2.3 clock block (Refuter, Opus 5.5, t4), 18 Oct 2026
Clone ~/dev/ETA-orbox-r18 at 2a4b5161. All runs inside my own `systemd-run --user --scope -p MemoryMax=4G` scopes (r18-pytest, r18-probe..4). Probes are scratch in /tmp/r18-probe/test_probe_r18.py, not in the repo. Overall: **REFUTED** (item 4 fails, plus F1).
1. **CONFIRMED.** `git diff --name-status bffc52f7 2a4b5161` gives `M tools/orbox-lab/orb2-cutter/o15/cutter_v2.py` and `A .../o15/tests/test_clock.py`. That is 2 files, 98+/5-, and nothing else moved.
2. **CONFIRMED.** `RULE = "v2.2"` is unchanged; only VERSION went to v2.3. `plan_key` (l.231), `byte_at`, the window/segment code (l.186-214) and the dd/ffmpeg cut have no hunks. The hunks are: the header comment, VERSION, a new `flac_frames`, a new `clock_of`, one line `clock = clock_of(...)` in write_package, `clock=clock` in the manifest dict, and the cmd_check clock lines. b0/b1 and the media sha are untouched.
3. **CONFIRMED.** `5 passed in 92.35s (0:01:32)`, exit 0 (serial, no xdist).
4. **REFUTED** (one sub-item fails):
   - +6 ppm, 3 h, irregular chunks of 6000-10000 samples, wall jitter gauss 150 us: CONFIRMED. sps error 0.00225 ppm, ppm_vs_wall 6.0, 181 anchors, fitted line max 0.049 ms, raw anchors max 0.48 ms, interpolation through anchors max 0.47 ms, check `diff -1.2 tol 6 ok`.
   - -6 ppm, same noise: CONFIRMED. Error -0.00411 ppm, line 0.069 ms, raw 0.41 ms, check `diff 2.5 tol 6 ok`.
   - flac 3 frames short on a 1 h window must FAIL: REFUTED under noise. At 150 us jitter, the 3-short flac PASSES (`diff -0.2 tol 2 ok`) and the untrimmed correct package FAILS (`diff 2.8 tol 2 BAD`). At 50 us jitter, 3-short still passes (`-1.8 ok`). Only with zero jitter does 3-short fail (`-2.6 BAD`, a margin of 0.6 frames). The flac length comes from b0/b1, which are interpolated from single noisy idx rows, so it carries about 1 frame of error per 60 us of wall jitter at each end. A tolerance of 2 frames at 1 h sits at the noise floor. This is partly the contract's tolerance, not only code: the lead should rule on tol, or on deriving expected frames from the fit at both ends.
   - Window with 1 idx row (and with 0): CONFIRMED. `clock_of` returns None, write_package writes `"clock": null` with no crash, and check exits 0.
5. **CONFIRMED.** The ORDERS-O24 grep over tools/orbox-lab is empty (exit 1). `gitleaks dir tools/orbox-lab`: `no leaks found`, exit 0.
## Flags
- **F1 (defect, reproduced): check gives a false FAIL on fractional windows.** check rebuilds the window from `window_*_utc`, which is truncated to whole seconds (`iso` uses timespec=seconds). A window clipped at the tape ends is fractional: `lo=tape_lo` and `hi=tape_hi` come from `wall_ns/1e9` (l.183, 189), and `ws=max(rs-900,lo)` / `we=min(re_+900,hi)` (l.207). Probe: a clean 0 ppm package with window_end +0.6 s gives `clock_frames 28809600 window*sps 28800000.0 diff 9600.0 tol 2 BAD`, exit 1. This contradicts the builder's flag that windows are whole seconds "in practice"; the first and last case of a day can hit it. Fix: store the exact window_start/end (or ns) in the clock block and use that in check.
- F2: a v2.3 package with `clock: null` prints "clock block absent (pre-v2.3 package, not checked)". The message is false for that package and hides the null.
- F3: tol = 2*ceil(hours) is looser than "2 frames per hour" (1.5 h gets 4, not 3). Minor.
- F4: `test_two_rows_use_endpoints` asserts nothing useful: its window holds 3 rows, and it accepts None or either method. The idx_endpoints branch is untested. That branch also divides by zero if both rows share a wall_ns (not reproduced; edge case).
- Lead rulings honoured (old packages keep no clock block; gaps stay in the fit), so they are not raised.

# R18b: re-refute O24b (4934b406), 18 Oct 2026
Clone detached at 4934b406, fetched from ~/dev/ETA-orbox-o24 orbox/o24-cutter-rate. Runs were in my own scopes r18b-pytest and r18b-probe (MemoryMax=4G). Overall: **CONFIRMED**, with one minor note.
1. **CONFIRMED.** `git diff --stat 2a4b5161 4934b406` touches only cutter_v2.py and tests/test_clock.py (54+/9-). The cutter hunks are the header comment, clock_of (sxx==0 guard, window_start_ns/window_end_ns) and cmd_check. RULE, plan_key, byte_at, the window code and dd/ffmpeg have no hunks; the only RULE match in the diff is the test reading `C.RULE`.
2. **CONFIRMED.** These are my R18 probes, run on real ffmpeg with the new tol, 14 passed, exit 0:
   - 3 h at +6 ppm: `diff -1.2 tol 14.0 ok`. At -6 ppm: `diff 2.5 tol 14.0 ok`.
   - 1 h at +6 ppm: `diff -2.0 tol 10.0 ok`. At -6 ppm: `diff -2.1 tol 10.0 ok`.
   - The 1 h package that failed in R18 now passes (`diff 2.8 tol 10.0 ok`).
   - 100 frames short fails (`diff -97.2 tol 10.0 BAD`, exit 1).
   - The +0.6 s fractional window passes (`diff 0.0 tol 9.0 ok`), so F1 is fixed.
   - 1 row and 0 rows give clock null, write_package does not crash, and check prints `clock null (fewer than 2 idx rows in window)`, so F2 is fixed.
   - 2 or 3 rows sharing one wall_ns give None with no crash. Same-wall rows plus one later row give idx_endpoints at 16000.0, which is correct.
   - 3 frames short now passes (`-2.6 ok`), as the O24b ruling intends.
3. **CONFIRMED.** Two real ffmpeg pipeline tests still run and pass: test_clock_and_check_pass[6.0/0.0] and test_check_fails_when_trimmed. They assert `flac_frames == (byte_offset_end - b0)//2` on real ffmpeg output and run the same cmd_check and flac_frames path. That independently validates the STREAMINFO offsets the stub mirrors (bytes 18:26, low 36 bits). The stub only bypasses ffdur and ffmpeg encoding, and the real tests cover both. My own real ffmpeg probes (1 h and 3 h, jittered) agree with the stub tests.
4. **CONFIRMED.** `12 passed in 258.26s (0:04:18)`, exit 0. The scrub grep is empty (exit 1). `gitleaks dir tools/orbox-lab`: `no leaks found`, exit 0.
Note (minor, not a defect): method is idx_endpoints whenever only 2 anchors are chosen (a window under about 60 s with many rows), not only when 2 rows exist. The header comment says "only two rows". The rate stays correct.
