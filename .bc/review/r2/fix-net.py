#!/usr/bin/env python3
"""The two changes that the review proposes in net.h, to measure them. usage: fix-net.py <knob folder>
1. A stored entry whose file cannot be deleted is not sent again in this power-on (else it blocks every younger entry). 2. The first time takes the later end of
the range: a clock that is behind can put a press of just after a change of case into the case before; a clock that is ahead can only be refused."""
import sys
p = sys.argv[1] + '/net.h'; s = open(p).read()
def rep(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a); s = s.replace(a, b)
rep("    Q.remove(seq); book.forget(seq); cAcked++; needMenu = true;\n", "    bool left = !Q.remove(seq) && Q.has(seq);\n    book.forget(seq); cAcked++; needMenu = true;\n    if (left) book.never(seq);\n")
rep("int64_t want = !synced || offsetMs < low - 1000 ? low : offsetMs > high + 1000 ? high : offsetMs;", "int64_t want = !synced ? high : offsetMs < low - 1000 ? low : offsetMs > high + 1000 ? high : offsetMs;")
open(p, 'w').write(s)
