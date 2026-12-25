#!/usr/bin/env python3
"""The change that the review proposes for `told` (nav.h only, to measure it; nav.ts needs the same). usage: fix-told.py <knob folder>
1. Home tells only after 1.5 s without an input of a person. 2. A row stays `told` only when its notice or its refused Result was on the glass for 1 s or more."""
import sys
p = sys.argv[1] + '/nav.h'; s = open(p).read()
def rep(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a); s = s.replace(a, b)
rep("  bool noCase = false;             // the gateway said", "  int64_t handAt = -100000;        // when a person last did something\n  bool noCase = false;             // the gateway said")
rep("  bool gone = false;               // confirm: the item", "  std::vector<int> tells;          // notice: the rows that this notice marked told\n  bool gone = false;               // confirm: the item")
rep("static Effect tell(State &s, int i, int64_t now) {\n", "static Effect tell(State &s, int i, int64_t now) {\n  if (now - s.handAt >= 0 && now - s.handAt < 1500) return NOEFF;\n")
rep("for (size_t k : news) s.done[k].told = true;", "for (size_t k : news) { s.done[k].told = true; n.tells.push_back(s.done[k].seq); }")
rep("  Mode &m = s.mode;\n  // \"Case changed\": ends", "  Mode &m = s.mode;\n  if (in.type != Input::TICK) {\n    s.handAt = now;\n    // left before anybody could read it: not told\n    if ((m.kind == Mode::NOTICE || (m.kind == Mode::RESULT && m.result == 2)) && m.until - now > RESULT_MS - 1000)\n      for (Done &d : s.done) if ((m.kind == Mode::RESULT && d.seq == m.entrySeq) || std::find(m.tells.begin(), m.tells.end(), d.seq) != m.tells.end()) d.told = false;\n  }\n  // \"Case changed\": ends")
s = s.replace('#include <memory>\n', '#include <algorithm>\n#include <memory>\n', 1)
open(p, 'w').write(s)
