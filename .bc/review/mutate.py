#!/usr/bin/env python3
# My mutations of the safety code against the shipped tests (hold, queue, proto, golden, cursor, contract, nav-diff, ui-shot scroll check).
# usage: python3 -I mutate.py <repo root> <ArduinoJson src> <LVGL dir>      (run tools/host/ui-shot.sh once before: it builds the LVGL archive)
import os, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
ROOT, AJ, LVGL = [os.path.abspath(a) for a in sys.argv[1:4]]
N, H, Q, V, K = 'net.h', 'hold.h', 'queue.h', 'nav.h', 'knob.ino'
M = [
 (N, 'an undone entry that is refused is held instead of deleted', 'if (undoWaits(seq)) {  // a person already undid it', 'if (false) {  // a person already undid it'),
 (N, 'refused after an undo: the undo request stays', 'Q.remove(seq); dropUndoOp(seq); book.forget(seq); countUnknown();\n    logLine(String("seq ") + seq + " refused after', 'Q.remove(seq); book.forget(seq); countUnknown();\n    logLine(String("seq ") + seq + " refused after'),
 (N, 'a new undo is not written to flash', 'undoOps.push_back(seq); saveUndoOps();', 'undoOps.push_back(seq);'),
 (N, 'a finished undo is not taken off the flash', 'undoOps.erase(undoOps.begin() + i); saveUndoOps(); return;', 'undoOps.erase(undoOps.begin() + i); return;'),
 (N, 'Remove on a held entry does not make it due', 'if (held) retryHeld(seq);  // its next answer decides', ''),
 (N, 'an entry from flash counts as never sent', 'else book.markSent(s);  // restored', 'else (void)0;  // restored'),
 (N, 'held is not read from flash into the book', 'if (d["held"] | false) book.hold(s, millis());', ''),
 (N, 'an unreadable file from flash counts as never sent', 'if (!Q.get(s, d)) { book.markSent(s); continue; }  // unreadable', 'if (!Q.get(s, d)) { continue; }  // unreadable'),
 (N, 'a sent entry is not marked as sent', 'if (sendReq(\'E\', s, "", 0, js)) book.markSent(s);', 'sendReq(\'E\', s, "", 0, js);'),
 (N, 'an entry that the socket refused counts as sent', 'if (sendReq(\'E\', s, "", 0, js)) book.markSent(s);', 'sendReq(\'E\', s, "", 0, js); book.markSent(s);'),
 (N, 'clock: corrected only from 60 s', 'llabs(want - offsetMs) > 1000', 'llabs(want - offsetMs) > 60000'),
 (N, 'clock: the notice window does not move', 'if (ns.mode.kind != nav::Mode::RESULT && ns.mode.kind != nav::Mode::NOTICE) return;', 'if (ns.mode.kind != nav::Mode::RESULT) return;'),
 (N, 'a failed write is not marked as never sent', 'book.hold(e.seq, millis()); book.never(e.seq);\n    nav::Input a;', 'book.hold(e.seq, millis());\n    nav::Input a;'),
 (N, 'the counter is not written before the entry', 'if ((uint32_t)e.seq > Q.seq()) Q.p.putUInt("seq", e.seq);  // counter', 'if (false) Q.p.putUInt("seq", e.seq);  // counter'),
 (N, 'an undo that gets retry is dropped', 'if (!ok && retry) { holdUntil = millis() + 3000; book.retried(seq, millis());', 'if (!ok && retry) { dropUndoOp(seq); holdUntil = millis() + 3000; book.retried(seq, millis());'),
 (N, 'a refused undo is not shown', 'u.ok = ok; u.error = err; feedNav(u);', 'u.ok = ok; u.error = err; if (ok) feedNav(u);'),
 (N, 'a refused undo: the row does not come back and nothing is shown', 'nav::Input u; u.type = nav::Input::UNDO_ACK; u.seq = seq; u.ok = ok;', 'nav::Input u; u.type = nav::Input::UNDO_ACK; u.seq = seq; u.ok = true;'),
 (N, 'a refused undo: no red ring, no log', 'if (!ok) { logLine(String("seq ") + seq + " undo refused: " + err); ledFlash(3); }', ''),
 (N, 'after a restart an undone entry shows again', 'x.undone = undoWaits(v[i]);', 'x.undone = false;'),
 (N, 'after a restart a row has no case label', 'x.label = (const char *)(d["label"] | "");', ''),
 (N, 'the held mark is not written to flash', 'd["held"] = true; d["why"] = err; if (!Q.put(seq, d))', 'd["held"] = true; d["why"] = err; if (false)'),
 (N, 'link lost: the open request stays open', 'linkUp = false; welcomed = false; out.kind = 0;\n}', 'linkUp = false; welcomed = false;\n}'),
 (N, 'a welcome makes held entries due only the first time', '  book.dueAll();\n  welcomed = true;', '  if (first) book.dueAll();\n  welcomed = true;'),
 (N, 'off is always sent as 0', 'm["off"] = d["off"] | 0; m["body"]', 'm["off"] = 0; m["body"]'),
 (N, 'an entry without a time counts the wrong way: off is added', '- (long long)(d["off"] | 0) * 60000LL;', '+ (long long)(d["off"] | 0) * 60000LL;'),
 (N, 'the time of a press does not take off into account', '(long long)(nowMs() - (int64_t)e.t_offset_min * 60000)', '(long long)(nowMs())'),
 (N, 'a retry does not wait 3 s', "cRetried++; holdUntil = millis() + 3000;", "cRetried++;"),
 (N, 'no label is stored with the entry', 'if (dn.seq == e.seq) label = dn.label;', 'if (false) label = dn.label;'),
 (N, 'ok of an entry leaves it in the book', 'Q.remove(seq); book.forget(seq); cAcked++;', 'Q.remove(seq); cAcked++;'),
 (N, 'unk of older software is not marked held', 'else if (unk && !(d["held"] | false)) { markUnknown(d); Q.put(s, d); }', ''),
 (N, 'demo entries on flash are shown and sent', 'static bool demoEntry(JsonDocument &d) { return String((const char *)(d["caseId"] | "")).startsWith("demo:"); }', 'static bool demoEntry(JsonDocument &d) { return false; }'),
 (H, 'a due held entry goes before a waiting undo', '    for (uint32_t s : undos) if (!std::binary_search(seqs.begin(), seqs.end(), s) && !waits(s, now)) return {UNDO, s};\n', ''),
 (H, 'an aside entry is compared without the wrap', 'if (reached(now, a->until)) a->aside = false;', 'if (now >= a->until) a->aside = false;'),
 (H, 'forget keeps "sent"', 'answered(s); drop(never_, s); drop(sent_, s);\n', 'answered(s); drop(never_, s);\n'),
 (Q, 'the temporary file is not checked before the rename', 'if (whole) { File r = LittleFS.open(TMP, "r"); whole = r && r.size() == want; if (r) r.close(); }', ''),
 (Q, 'a write that was cut short is accepted', 'bool whole = n == want && n > 0;', 'bool whole = true;'),
 (Q, 'a failed rename is reported as written', 'if (!whole || !LittleFS.rename(TMP, path(s).c_str())) { LittleFS.remove(TMP); return false; }', 'if (!whole) { LittleFS.remove(TMP); return false; } LittleFS.rename(TMP, path(s).c_str());'),
 (Q, 'the list in RAM loses an entry that could not be removed', 'if (r || !LittleFS.exists(path(s))) idx.erase', 'idx.erase'),
 (V, 'Remove does not mark the row', 'static Effect undoFromLast(State &s, int seq) {\n  markUndone(s, seq);', 'static Effect undoFromLast(State &s, int seq) {'),
 (V, 'a refused undo leaves the row hidden', 'for (Done &d : s.done) if (d.seq == in.seq) d.undone = false;', ''),
 (K, 'feed(): opening the held screen does not send', '  net::heldOpened(was);\n', ''),
 (K, 'feed(): an undo does nothing', '  else if (e.kind == nav::Effect::UNDO) net::undoReq(e.seq);\n', ''),
 (K, 'setup(): what is held is not read at start', '  net::loadState();\n', ''),
 (K, 'setup(): the list is not put back at start', 'ns = nav::initial(&menus[0], TZ_MIN, (int)Q.seq(), net::restoreDone(TZ_MIN));', 'ns = nav::initial(&menus[0], TZ_MIN, (int)Q.seq());'),
 (K, 'setup(): the clock is UTC again (F1)', 'ns = nav::initial(&menus[0], TZ_MIN,', 'ns = nav::initial(&menus[0], 0,'),
 (K, 'held rows are not amber', 'held ? 0xFFB300 : 0xB0B0B0', '0xB0B0B0'),
]
FL = ['-std=c++17', '-O0', '-w']
def sh(cmd, cwd): return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=400)
def tests(host, d, f):
    j = os.path.join
    progs = []
    if f in (H,): progs += [('hold', 'hold-test.cpp', [])]
    if f in (Q,): progs += [('queue', 'queue-test.cpp', ['-Istubs'])]
    if f in (N, H, Q, V): progs += [('proto', 'proto-test.cpp', ['-Istubs'])]
    if f in (V,): progs += [('golden', 'main.cpp', []), ('cursor', 'cursor-test.cpp', []), ('contract', 'contract-test.cpp', [])]
    for name, src, inc in progs:
        c = sh(['g++', *FL, *inc, '-I.', '-I' + AJ, src, '-o', j(d, name)], host)
        if c.returncode: return 'does not compile: ' + c.stderr[-200:]
        r = sh([j(d, name)], host)
        if r.returncode:
            bad = [l.strip() for l in r.stdout.splitlines() if 'FAIL' in l]
            return name + ': ' + (bad[0] if bad else 'exit %d' % r.returncode)
    if f == V:
        sh(['g++', *FL, '-I.', '-I' + AJ, 'nav-diff.cpp', '-o', j(d, 'nd')], host)
        sh(['node', 'nav-diff.mjs', 'gen', '5', '300', '60', j(d, 's.jsonl')], host)
        r = subprocess.run('"%s" "%s" | node nav-diff.mjs compare "%s"' % (j(d, 'nd'), j(d, 's.jsonl'), j(d, 's.jsonl')), shell=True, cwd=host, capture_output=True, text=True)
        if r.returncode: return 'nav-diff'
    if f == K:
        lib = [x for x in os.listdir('/tmp/knob-ui-build') if x.endswith('.a')][0]
        t = open(j(host, '../../knob/knob.ino')).read(); a = t.index('// ---- UI (LVGL 9'); b = t.index('// ---- input -> nav')
        open(j(d, 'ui-cut.inc'), 'w').write(t[a:b])
        c = sh(['g++', *FL, '-DLV_CONF_INCLUDE_SIMPLE', '-I../../knob', '-I' + LVGL, '-Istubs', '-I.', '-I' + AJ, '-I' + d, 'ui-shot.cpp', '/tmp/knob-ui-build/' + lib, '-o', j(d, 'ui')], host)
        if c.returncode: return 'does not compile: ' + c.stderr[-200:]
        os.mkdir(j(d, 'png')); r = sh([j(d, 'ui'), j(d, 'png')], host)
        if r.returncode: return 'ui-shot'
    return None
def one(m):
    f, what, old, new = m
    d = tempfile.mkdtemp(prefix='rev-mut.')
    try:
        for s in ('knob', 'tools/host', 'ref'): shutil.copytree(os.path.join(ROOT, s), os.path.join(d, 'r', s))
        p = os.path.join(d, 'r/knob', f); t = open(p).read()
        if t.count(old) != 1: return (f, what, 'MUTATION NOT APPLIED (%d places)' % t.count(old))
        open(p, 'w').write(t.replace(old, new))
        return (f, what, tests(os.path.join(d, 'r/tools/host'), d, f))
    finally: shutil.rmtree(d, ignore_errors=True)
with ThreadPoolExecutor(2) as ex: res = list(ex.map(one, M))
alive = [r for r in res if r[2] is None]
for f, what, r in res: print(('SURVIVES ' if r is None else 'noticed  ') + f + ': ' + what + ('' if r is None else '   [' + r[:110] + ']'))
print('%d mutations, %d noticed, %d survive' % (len(res), len(res) - len(alive), len(alive)))
