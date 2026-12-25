#!/usr/bin/env python3
"""The screen rules of spec version 5 ("a message cannot be missed", nav.ts 7149f51) put into a copy of nav.h, only to measure them before the builder ports them.
usage: port-v5.py <knob folder>"""
import sys
p = sys.argv[1] + '/nav.h'; s = open(p).read()
def rep(a, b, n=1):
    global s
    assert s.count(a) == n, (s.count(a), a); s = s.replace(a, b)
rep("static const int64_t RESULT_MS = 10000, ARM_MS = 3000, NOTICE_MS = 3000;", "static const int64_t RESULT_MS = 10000, ARM_MS = 3000, NOTICE_MS = 3000, READ_MS = 1200;")
rep("  bool gone = false;               // confirm: the item", "  bool calm = false;               // refused result, Home's notice: past its 10 s, the ring goes\n  int64_t since = 0; bool hasSince = false;  // held: when it replaced the Cancel screen by itself\n  bool gone = false;               // confirm: the item")
rep("static Effect goHome(State &s, int i = -1) {", """static bool justCameUp(const Mode &m, int64_t now) {
  if (m.kind == Mode::NOTICE) return now < m.until - (m.hasBody ? RESULT_MS : NOTICE_MS) + READ_MS;
  if (m.kind == Mode::RESULT && m.result == 2) return now < m.until - RESULT_MS + READ_MS;
  return m.kind == Mode::HELD && m.hasSince && now < m.since + READ_MS;
}
static Effect goHome(State &s, int i = -1) {""")
rep("h.kind = Mode::HELD; h.seq = m.seq; return toMode(s, h); }\n  if (m.kind != Mode::RESULT", "h.kind = Mode::HELD; h.seq = m.seq; h.since = now; h.hasSince = true; return toMode(s, h); }\n  if (m.kind != Mode::RESULT")
rep("""  m.result = in.ok ? 0 : 2;
  if (!in.ok) m.until = now + RESULT_MS;
  return NOEFF;""", """  if (!in.ok) { if (m.result != 2) { m.result = 2; m.until = now + RESULT_MS; } return NOEFF; }
  if (m.result == 2) { m.until = now + RESULT_MS; m.calm = false; m.arm = 0; }
  m.result = 0;
  return NOEFF;""")
rep("if (s.done[k].seq == in.seq && s.done[k].undone) s.done.erase", "if (s.done[k].seq == in.seq && (s.done[k].undone || (s.done[k].hasStands && s.done[k].status != 3))) s.done.erase")
rep("""    Effect e = in.type == Input::ACK ? ack(s, in, now) : in.type == Input::UNDO_ACK ? undoAck(s, in) : refresh(s, in.menu, now);
    sameRow(s, wasLast, seq);
    return e;""", """    int looks = 0; for (const Done &d : s.done) looks += needsLook(d);
    Effect e = in.type == Input::ACK ? ack(s, in, now) : in.type == Input::UNDO_ACK ? undoAck(s, in) : refresh(s, in.menu, now);
    sameRow(s, wasLast, seq);
    if (in.type != Input::MENU && s.mode.kind == Mode::NOTICE && s.mode.i >= 0) {
      int left = 0; for (const Done &d : s.done) left += needsLook(d);
      if (left < looks) { for (Done &d : s.done) if (needsLook(d)) d.told = false; goHome(s, s.mode.i); }
    }
    return e;""")
rep("""  if (m.kind == Mode::NOTICE) return (in.type == Input::TICK && now < m.until) ? NOEFF : goHome(s, m.i);""", """  if (in.type != Input::TICK && justCameUp(m, now)) return NOEFF;
  if (m.kind == Mode::NOTICE) {
    if (in.type != Input::TICK) return goHome(s, m.i);
    if (now < m.until || m.calm) return NOEFF;
    if (m.i < 0) return goHome(s);
    m.calm = true; return NOEFF;
  }""")
rep("if (m.kind == Mode::RESULT && in.type != Input::TICK && now >= m.until) return goHome(s);", "if (m.kind == Mode::RESULT && m.result != 2 && in.type != Input::TICK && now >= m.until) return goHome(s);")
rep("if (m.kind == Mode::RESULT && now >= m.until) return goHome(s);", "if (m.kind == Mode::RESULT && now >= m.until) { if (m.result != 2) return goHome(s); m.calm = true; return NOEFF; }")
rep("if (in.type == Input::HOLD) return m.result == 2 ? goHome(s) : undoSeq(s, m.entrySeq);", """if (in.type == Input::HOLD) {
      if (m.result != 2) return undoSeq(s, m.entrySeq);
      for (const Done &d : s.done) if (d.seq == m.entrySeq && d.status == 3 && !d.undone) { Mode h; h.kind = Mode::HELD; h.seq = m.entrySeq; return toMode(s, h); }
      return goHome(s);
    }""")
rep("sc.hasValue = true; sc.ring = 3; return sc;", "sc.hasValue = true; sc.ring = m.calm ? 0 : 3; return sc;")
rep("sc.ring = m.result == 0 ? 1 : m.result == 1 ? 2 : 3;", "sc.ring = m.result == 0 ? 1 : m.result == 1 ? 2 : m.calm ? 0 : 3;")
rep("sc.hasValue = true; sc.ring = 3; } else { sc.hint", "sc.hasValue = true; sc.ring = m.calm ? 0 : 3; } else { sc.hint")
open(p, 'w').write(s)
