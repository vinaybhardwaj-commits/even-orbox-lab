#!/usr/bin/env python3
"""The changes that the review of cc6f9d5 proposes, to measure them. usage: fix-v6.py <knob folder>"""
import sys
def rep(name, a, b):
    p = sys.argv[1] + '/' + name; s = open(p).read(); assert s.count(a) == 1, (s.count(a), a); open(p, 'w').write(s.replace(a, b))
# 1. a cancel for a stored entry asks the server also when its file cannot be read any more
rep('net.h', "  if (exists && !got) {  // F10", "  if (exists && !got && !book.isStored(seq)) {  // F10")
# 2. a cancel that waits for an entry that is never sent (its file cannot be read) goes out
rep('hold.h', "|| in(stored_, s)) offer(UNDO, s);", "|| in(never_, s)) offer(UNDO, s);")
# 3. an entry that got no time at the first welcome (the flash was full) gets it when its turn comes
rep('net.h', "if (!d[\"t_ms\"].is<long long>()) { book.later(s, now); continue; }", "if (!d[\"t_ms\"].is<long long>()) { if (synced) assignTimes(); book.later(s, now); continue; }")
# 4. a request for a menu that is a minute late goes before what has failed already
rep('net.h', "    if (p.kind == hold::NONE) return false;\n", "    if (p.kind == hold::NONE) return false;\n    if (!aside && book.failedTries(p.seq) && (int32_t)(now - nextMenuAt) >= 60000) return false;\n")
