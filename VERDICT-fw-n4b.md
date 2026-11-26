# VERDICT fw-n4b (knob-fw 2cd8fdd..d9f6f52: f994ede fixes, d9f6f52 network task)
Refuter: Opus 5.5 (claude-opus-5-5). I did not build this.
I did not open the serial port, flash or commit. Scratch files are in /tmp/refute-n4 on the Yoga.

## Verdict: GO. No blockers.
The N4 B1 fix, the fmtNum change and the demo drop are correct and tested.
The ws task keeps every piece of nav, queue and seq state on the main loop, so I found no unlocked shared state that can corrupt an entry.
What is left is robustness under overflow and reconnect. Everything below fails safe or recovers.

## Fixes from fw-n4, checked
- B1:
  - `const Pending p = pin;`: an Offset press and an Offset Save now carry the full body and line (host check).
  - Mutation check: with the fix reverted in a scratch copy, the new rule "ext: B1 an Offset store carries the full body and line" FAILS (31/32). So the regression test bites.
- fmtNum %.7g: the differential is exact again (it read 0.200000002980232 before).
- demoStore(e): feed() returns before Q.push for any demo: store, and a rule checks it.

## Concurrency review (d9f6f52)
- Task split:
  - The "ws" task (core 0, 16 KB, prio 1) owns `wsc` alone: begin, loop, sendTXT, disconnect. wsEvent only posts to rxq.
  - onFrame, nav::step, Q (LittleFS), the seq counter, undoOps, out, linkUp and welcomed run only on the main loop, in wsPump, feed and tickProtocol.
  - I grepped: no `wsc.` call remains outside the task, and the task touches no nav or queue state.
- Stack: 16 KB for an mbedTLS handshake is ample. The loopTask default is 8 KB and TLS worked there before. Not measured on the device.
- TLS:
  - The CA is parsed with MBEDTLS_SSL_VERIFY_REQUIRED, so the chain is verified.
  - mbedtls_ssl_set_hostname(host) checks the host.
  - The Arduino-ESP32 3.3.8 sdkconfig has CONFIG_MBEDTLS_HAVE_TIME_DATE not set, so no dates are checked (as allowed).
  - An empty CA string is parsed, fails, and the connect fails closed; the client never falls back to insecure.
  - The CA pointer (taskCa.c_str()) stays valid while the client runs, because main rewrites taskCa only when the task is idle.
- Blocking on the main loop: none on the network path (no NTP wait, no DNS, async Wi-Fi). Older items remain (fix soon 4).

## Fix soon (not blocking)
1. rxq has depth 4 and xQueueSend(..., 0) drops silently.
   - A dropped ack self-heals: the 20 s reply timeout resends, and the gateway's duplicate guard answers ok dup.
   - A dropped menu or no_case push is safe: entries are refused case_closed until the next 30 s menu request.
   - A dropped welcome is not self-healing. Wi-Fi mode sends hello only on CONNECTED, so the knob stays linked, not welcomed, and never drains its queue until the socket drops.
   - It needs more than 4 events backed up while the main loop stalls at connect time, so it is unlikely.
   - Fix: depth 16, a short blocking post (or never drop types 1 and 2), and a hello retry in Wi-Fi mode after 5 s without a welcome.
2. txq is flushed only on a deliberate disconnect (wsWant false), not on the library's own auto-reconnect.
   - A frame queued for the old socket can go out first on the new socket, before hello. The gateway closes it with 4401 and the next reconnect is clean.
   - Fix: flush txq on WStype_DISCONNECTED in the task.
3. wsWant, wsBusy and taskHost/taskPath/taskCa are handed over with plain volatile flags, with no barrier or lock. A real race needs Wi-Fi to drop and rejoin within the task's 2-20 ms poll, so the risk is low.
   - Fix: send the connect parameters to the task as a message on a control queue.
4. Main-loop work grows with the backlog (older than this change):
   - The 200 ms qCheck scan deserialises every queued LittleFS file.
   - countUnknown() re-reads them all on every ack.
   - A long offline backlog therefore stalls the UI. This is the next likely cause of a "frozen UI". Keep an in-RAM index of the queue.
5. Log uxTaskGetStackHighWaterMark("ws") in `net status`, to confirm 16 KB on the device.

## Counts (by me, on the Yoga)
- tools/host/run.sh: knob 11/11, touch 13/13, extra rules 32/32, swipe fuzz 500 with 0 violations. GOLDEN ALL PASS.
- Differential vs ref/nav.ts (unchanged, 66c2018), on the committed nav.h:
  - Seeds 7, 99, 4242 and 777: 3,800 sequences, 190,000 steps, 0 mismatches (effects, modes, noCase, done, screens).
  - I made no patches this time.
- Offset host check: press and Save both carry the full body and line.
