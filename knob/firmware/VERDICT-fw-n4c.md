# VERDICT fw-n4c (knob-fw d9f6f52..ff256e3: rx ring, hello retry, tx flush, control queue)
Refuter: Opus 5.5 (claude-opus-5-5). I did not build this. No serial, no flash, no commit.

## Verdict: GO. No blockers. Ready for V to try.

## Checked
- Deadlock and priority inversion: the ring mutex is the only lock. It is held only for array moves in push() and pop(), with no blocking call, no malloc and no free inside it (malloc in wsPost and free in the caller both happen outside the lock).
  - It is never nested and never taken with another lock.
  - Both users run at priority 1 (ws task on core 0, loop on core 1), and FreeRTOS mutexes inherit priority. No deadlock and no inversion is possible.
- Control events: connect and disconnect are never dropped while any data event can go instead. Only a ring of 16 control events (a dead main loop) can lose one. wsq-test covers this.
- Losing an ack: a dropped data event (ack or push) still self-heals.
  - The 20 s reply timeout resends, and the gateway duplicate guard answers ok dup.
  - Flushing txq on connect and on disconnect discards unsent entry and undo frames. linkDown resets `out` and undoOps is persisted, so both are resent after the next welcome.
  - No path loses an entry or an undo for good.
- CA ownership:
  - wsCtl strdup()s the CA into the message. The task copies it into its own `ca` String and frees the message's copy.
  - beginSslWithCA keeps ca.c_str(), and `ca` is reassigned only after stopIt() has disconnected. The pointer stays valid.
  - A host longer than 95 or a path longer than 159 bytes is cut short. That fails closed (TLS host mismatch or 404), which is acceptable.
- Hello retry: hello is resent every 5 s, and after 3 hellos the knob reconnects. The status icon turns white only after the welcome (linked() == welcomed).
- nav.h and golden.h are unchanged since N4b, so the earlier differential (190,000 steps, 0 mismatches) still applies.

## Fix soon (not blocking)
1. H_RECONNECT ignores wsCtl(3) failing (ctlq full).
   - main has already set linkUp=false, so helloAction stays H_NONE. The knob then stays unwelcomed until the socket drops by itself.
   - This needs 4 control messages pending at once, so it is very unlikely.
   - Fix: on failure keep linkUp and retry next tick, as wsStopPending does.
2. A frame that main enqueues after the library's auto-reconnect flushed txq, but before main has processed the queued disconnect, can still precede hello on the new socket.
   - The gateway closes it with 4401, and the next connect is clean.
   - Fix: tag frames with a connection generation and drop older ones in the task.

## Counts (by me, on the Yoga)
- tools/host/run.sh: knob 11/11, touch 13/13, extra rules 32/32, swipe fuzz 500 with 0 violations (GOLDEN ALL PASS).
- wsq-test: 10/10 (WSQ ALL PASS).
