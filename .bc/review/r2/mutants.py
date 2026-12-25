#!/usr/bin/env python3
"""Round 2: my own faults, planted one at a time in a copy of the firmware. For each: do the shipped tests notice it, does my simulation?
usage: mutants.py [ids...] [--only shipped|sim]     results go to /tmp/r2-mut/results.jsonl
AJ, LVGL as for tools/host/run.sh."""
import json, os, re, shutil, subprocess, sys, time
HERE = os.path.dirname(os.path.abspath(__file__)); REPO = os.environ.get('FWREPO', os.path.abspath(HERE + '/../../..'))   # FWREPO: another checkout of the firmware
AJ = os.environ.get('AJ', '/home/claude/fw-deps/ArduinoJson/src'); LVGL = os.environ.get('LVGL', '/home/claude/fw-deps/lvgl')
OUT = os.environ.get('MUTOUT', '/tmp/r2-mut')
N, H, Q, V, K = 'knob/net.h', 'knob/hold.h', 'knob/queue.h', 'knob/nav.h', 'knob/knob.ino'
# (id, file, old text, new text, what it does)
M = [
 ('n01', N, "cancels.erase(cancels.begin() + i); saveCancels(); return; }", "cancels.erase(cancels.begin() + i); return; }", "a finished cancel stays in the file"),
 ('n02', N, "if (out.kind == 'E' && out.seq == seq) out.kind = 0;\n  if (ok) {", "out.kind = 0;\n  if (ok) {", "any ack frees the line, also a late one for another entry"),
 ('n03', N, "if (Q.has(seq) && !Q.remove(seq)) { book.refused(seq, millis()); return; }  // tried again with the next refusal\n    dropCancel(seq); book.forget(seq);", "dropCancel(seq);\n    if (Q.has(seq) && !Q.remove(seq)) { book.refused(seq, millis()); return; }\n    book.forget(seq);", "refused after an undo: the cancel is dropped before the entry (a power cut between brings the entry back)"),
 ('n04', N, "linkUp = false; welcomed = false; late = false; out.kind = 0;", "linkUp = false; welcomed = false; out.kind = 0;", "`late` of an old link survives linkDown (still cleared at the next connect)"),
 ('n05', N, "linkUp = true; late = false; helloTries = 0;", "linkUp = true; helloTries = 0;", "`late` is not cleared at a connect (still cleared at linkDown)"),
 ('n06', N, "late = doc[\"late\"] | false;", "if (doc[\"late\"] | false) late = true;", "a menu without `late` does not clear it (the app was taken back while linked)"),
 ('n07', N, "for (auto &c : cancels) top = max(top, c.seq);", "", "the counter may fall below the number of a waiting cancel"),
 ('n08', N, "bool ok = (uint32_t)e.seq <= Q.seq() || Q.p.putUInt(\"seq\", e.seq) > 0;\n  ok = ok && Q.push(e.seq, e.caseId, e.body, e.line, e.t_offset_min, millis(), synced ? (long long)(nowMs() - (int64_t)e.t_offset_min * 60000) : 0LL, label);", "bool ok = Q.push(e.seq, e.caseId, e.body, e.line, e.t_offset_min, millis(), synced ? (long long)(nowMs() - (int64_t)e.t_offset_min * 60000) : 0LL, label);\n  ok = ok && ((uint32_t)e.seq <= Q.seq() || Q.p.putUInt(\"seq\", e.seq) > 0);", "the entry file is written before the counter"),
 ('n09', N, "if (sendReq('E', s, \"\", 0, js)) book.markSent(s);", "sendReq('E', s, \"\", 0, js);", "a sent entry is not marked as sent"),
 ('n10', N, "else book.markSent(s);  // restored", ";  // restored", "an entry found on flash at the start counts as never sent"),
 ('n11', N, "  book.answered(seq);\n  saveCancels();\n}", "  saveCancels();\n}", "a new cancel keeps the failed tries of its entry"),
 ('n12', N, "if (held) retryHeld(seq);  // its next answer decides", "", "Remove on a held entry that may have been stored does not make it due"),
 ('n13', N, "if (!f.length()) pauseAfterRetry();", "", "no pause after an error frame"),
 ('n14', N, "if (first) assignTimes();", "assignTimes();", "times are given at every welcome (harmless?)"),
 ('n15', N, "- (long long)(d[\"off\"] | 0) * 60000LL;", ";", "an entry made before the first welcome loses its `min ago`"),
 ('n16', N, "book.dueAll();\n  welcomed = true;", "welcomed = true;", "a new link does not try held entries"),
 ('n17', N, "if (lastCaseKey.length() && key != lastCaseKey) book.dueAll();", "", "a change of case or signature does not try held entries"),
 ('n18', N, "if (f == \"menu\") menuOpen = false;", "", "an error for a menu request leaves its start time in place"),
 ('n19', N, "else if (e.type == 3 && e.data && linkUp) onFrame(e.data);", "else if (e.type == 3 && e.data) onFrame(e.data);", "frames count also while the socket is down"),
 ('n20', N, "if (!cancelsDirty && importPending) importPending = !LittleFS.rename(\"/undo.json\", \"/undo.old\");", "importPending = false;", "the older /undo.json is never moved away, so its cancels come back at every start"),
 ('n21', N, "cancelsTriedAt = millis();\n  if (!cancelsDirty", "if (!cancelsDirty", "a failed write of the cancels is tried again at every loop"),
 ('n22', N, "if (synced && want == offsetMs) return;\n  int64_t before", "if (synced) return;\n  int64_t before", "the clock is set once per power-on (F14 undone)"),
 ('n23', N, "offsetMs > high + 1000 ? high : offsetMs;", "offsetMs;", "the clock never goes back"),
 ('n24', N, "if (!needMenu && !menuOpen) { menuOpen = true; menuOpenAt = out.sentAt; }", "if (!needMenu) { menuOpen = true; menuOpenAt = out.sentAt; }", "the range starts at the newest unanswered menu request"),
 ('n25', N, "if (c.refused) { x.hasStands = true; x.stands = nav::reasonOf(c.no); }\n    r.push_back(x);\n  }", "r.push_back(x);\n  }", "after a restart a refused cancel is a plain row"),
 ('n26', N, "if (out.kind == 'E' || out.kind == 'U') book.retried(out.seq, now);  // counts as a retry", "", "no answer in 20 s does not count as a try"),
 ('n27', N, "else if (c) { c->refused = true; c->no = err; saveCancels(); }", "else if (c) { c->refused = true; c->no = err; }", "the refusal of a cancel is not written"),
 ('n28', N, "if (!Q.get(s, d)) { book.hold(s, millis()); book.never(s); continue; }", "if (!Q.get(s, d)) continue;", "an unreadable file is not held in the book"),
 ('n29', N, "if (!synced) setClock(e.seq, NO_CLOCK);", "", "before the first welcome a row shows the uptime as its time"),
 ('n30', N, "if (first) { cRefused++; needMenu = true;", "{ cRefused++; needMenu = true;", "every refusal of a held entry logs, flashes red and asks for a menu"),
 ('n31', N, "  out.kind = 0;\n  return false;\n}", "  return true;\n}", "a frame the socket did not take waits 20 s for a reply"),
 ('n32', N, "if (wsWant) {\n      if (e.type == 1)", "{\n      if (e.type == 1)", "events of an old connection count while none is wanted"),
 ('h01', H, "if (now - a->since >= ASIDE_MS) a->waiting = false;", "", "what stepped aside never comes back"),
 ('h02', H, "hold(s, now); drop(sent_, s); }", "hold(s, now); }", "after a refusal the entry still counts as sent"),
 ('h03', H, "answered(s); drop(never_, s); drop(sent_, s);", "answered(s); drop(sent_, s);", "a number stays in the never list"),
 ('h04', H, ": s < best.seq)));", ": s > best.seq)));", "the newest first instead of the oldest"),
 ('h05', H, "if (!aside && best.kind != NONE) return best;", "", "held entries compete with new ones"),
 ('h06', H, "if (!h.due && now - h.since >= HELD_AGAIN_MS) h.due = true;", ";", "a held entry is not tried again by time"),
 ('h07', H, "if (a.tries < RETRY_LIMIT) a.tries++;", "a.tries++;", "tries are counted without a limit"),
 ('h08', H, "if (h) { h->since = now; h->due = false; }", "if (h) { h->since = now; }", "a held entry stays due after a refusal: it is sent again and again"),
 ('q01', Q, "if (r || !LittleFS.exists(path(s))) idx.erase", "idx.erase", "a file that could not be deleted leaves the RAM list"),
 ('q02', Q, "bool whole = n == want && n > 0;", "bool whole = n > 0;", "a short write counts as whole"),
 ('q03', Q, "if (LittleFS.exists(TMP)) LittleFS.remove(TMP);", "", "the temporary file of a power cut stays"),
 ('q04', Q, "if (!whole || !LittleFS.rename(tmp, dest)) { LittleFS.remove(tmp); return false; }", "if (!whole) { LittleFS.remove(tmp); return false; }\n  LittleFS.rename(tmp, dest);", "a failed rename counts as written"),
 ('q05', Q, "if (label.length()) d[\"label\"] = label;", "", "the label of the case is not kept in the file"),
 ('v01', V, "for (size_t k : news) s.done[k].told = true;", "", "Home tells again and again"),
 ('v02', V, "x.stands = \"\"; x.hasStands = false; x.told = false;", "x.told = true;", "an opened `Not undone` row never becomes plain"),
 ('v03', V, "if (!(d.status != 1 || d.undone || d.hasStands || ++plain <= KEEP)) continue;", "if (!(d.undone || d.hasStands || ++plain <= KEEP)) continue;", "the limit of 60 rows also cuts queued and held rows"),
 ('v04', V, "if (m.kind == Mode::CANCEL && m.seq == in.seq && !in.ok) { Mode h; h.kind = Mode::HELD; h.seq = m.seq; return toMode(s, h); }", "", "the Cancel screen stays when its entry is refused"),
 ('v05', V, "if (s.done[k].seq == in.seq && s.done[k].undone) s.done.erase", "if (s.done[k].seq == in.seq) s.done.erase", "a late `undone` also removes a row that is not undone"),
 ('v06', V, "if (!in.ok) m.until = now + RESULT_MS;", "", "a refusal on the Result does not start its 10 s again"),
 ('v07', V, "d.told = !in.ok && (watched || d.told);", "d.told = !in.ok;", "every refused entry counts as told"),
 ('v08', V, "if (d.status != 3) { d.stands", "{ d.stands", "a held entry gets `not undone` too"),
 ('v09', V, "sameRow(s, wasLast, seq);", "", "the cursor of Last stays on the row number, not on the entry"),
 ('v10', V, "if (in.type == Input::HOLD) return undoFromLast(s, m.seq);\n    return in.type == Input::PRESS || in.type == Input::TURN ? backToLast(s) : NOEFF;", "if (in.type == Input::HOLD || in.type == Input::PRESS) return undoFromLast(s, m.seq);\n    return in.type == Input::TURN ? backToLast(s) : NOEFF;", "a press on the held screen removes the only copy"),
 # one for each question of the brief, to show that the simulation would see it
 ('p01', N, "    book.retried(seq, millis());\n    Serial.printf(\"ACK seq=%u retry", "    book.retried(seq, millis()); if (book.failedTries(seq) >= 3) { Q.remove(seq); book.forget(seq); }\n    Serial.printf(\"ACK seq=%u retry", "an entry is given up after three `retry`"),
 ('p02', N, "if (sendReq('E', s, \"\", 0, js)) book.markSent(s);", "if (sendReq('E', s, \"\", 0, js)) { book.markSent(s); for (auto &x : ns.done) if (x.seq == (int)s && x.status == 0) x.status = 1; }", "a row counts as saved as soon as the entry is sent"),
 ('p03', N, "if (out.kind == 'E' || out.kind == 'U') book.retried(out.seq, now);  // counts as a retry", "if (out.kind == 'E') { JsonDocument d; uint32_t o = out.seq, n = (uint32_t)++ns.seq; if (Q.get(o, d)) { d[\"seq\"] = n; Q.p.putUInt(\"seq\", n); Q.put(n, d); Q.remove(o); book.forget(o); for (auto &x : ns.done) if (x.seq == (int)o) x.seq = (int)n; } } else if (out.kind == 'U') book.retried(out.seq, now);", "an entry without an answer gets a new number"),
 ('p04', H, ": t < bestTries || (t == bestTries && (k != best.kind ? k == UNDO : s < best.seq)));", ": (k != best.kind ? k == UNDO : s < best.seq));", "failed tries do not count in the order: the oldest first"),
 ('p05', N, "int64_t want = !synced || offsetMs < low - 1000 ? low : offsetMs > high + 1000 ? high : offsetMs;", "int64_t want = low;", "the clock takes every answer as if it had taken no time"),
 ('p06', N, "m[\"caseId\"] = d[\"caseId\"]; m[\"t\"]", "m[\"caseId\"] = ns.menu->caseId; m[\"t\"]", "an entry goes to the case on the screen now, not to its own"),
 ('p07', N, "if (!ok && retry) { pauseAfterRetry(); book.retried(seq, millis());", "if (!ok && retry) { pauseAfterRetry(); book.retried(seq, millis()); if (book.failedTries(seq) >= 3) dropCancel(seq);", "a cancel is given up after three `retry`"),
 ('p08', N, "if (synced && want == offsetMs) return;", "if (synced && want == offsetMs) return;\n  if (synced) want += 400;", "every correction of the clock adds 0.4 s"),
 ('p09', N, "book.markSent(s);\n    return true;", "book.markSent(s); else { out.kind = 'E'; }\n    return true;", "a frame the socket did not take still waits for its answer"),
 # for cc6f9d5
 ('s01', N, "bool never = !book.isStored(seq) && (", "bool never = (", "a cancel of a stored entry whose file stays asks nobody"),
 ('s02', H, " || in(stored_, s)) offer(UNDO, s);", ") offer(UNDO, s);", "the cancel of such an entry never goes out"),
 ('s03', N, "if (left) { book.stored(seq);", "if (left) { book.never(seq);", "such an entry is only marked as never sent"),
 ('s04', N, "if (book.isStored(seq) && Q.remove(seq)) book.forget(seq);", "", "its file is not tried again at the ok of the cancel"),
 ('s05', N, "  if (ns.hasHand) ns.hand += delta;", "", "the last hand does not move with the clock"),
 ('s06', N, "int64_t want = !synced ? high :", "int64_t want = !synced ? low :", "the first welcome takes the earlier end again"),
 ('k01', K, "else if (e.kind == nav::Effect::SEEN) net::seen(e.seq);", "", "an opened `Not undone` is not told to the net layer"),
 ('k02', K, "net::heldOpened(was);", "", "opening a held entry does not try it again"),
]
SHIPPED = {   # which of the shipped programmes compile the changed file
 N: ['proto-test', 'knob-test', 'queue-test'], H: ['hold-test', 'proto-test', 'knob-test'], Q: ['queue-test', 'proto-test', 'knob-test'],
 V: ['main', 'proto-test', 'knob-test', 'cursor-test', 'contract-test', 'ui-test', 'nav-diff'], K: ['knob-test', 'ui-test', 'proto-test'] }
def sh(cmd, cwd=None, env=None, timeout=1500):
    e = dict(os.environ); e.update(env or {})
    try: p = subprocess.run(cmd, shell=True, cwd=cwd, env=e, capture_output=True, text=True, timeout=timeout); return p.returncode, p.stdout + p.stderr
    except subprocess.TimeoutExpired: return 124, 'timeout'
def shipped(d, file):
    t = d + '/tools/host'; F = '-std=c++17 -O0 -w -Istubs -I. -I%s/cut -I%s' % (d, AJ)
    rc, o = sh('./cut.sh %s/cut' % d, t)
    if rc: return 'cut.sh', o[-200:]
    for name in SHIPPED[file]:
        if name == 'nav-diff': rc, o = sh('./nav-diff.sh 1500 60 "77 78"', t, {'AJ': AJ})
        elif name == 'ui-test': rc, o = sh('SRC=ui-test.cpp ./ui-shot.sh %s/ui' % d, t, {'AJ': AJ, 'LVGL': LVGL})
        else: rc, o = sh('g++ %s %s.cpp -o %s/%s && %s/%s' % (F, name, d, name, d, name), t)
        if rc: return name, ' / '.join(x.strip() for x in o.splitlines() if re.search(r'FAIL|differ|error|not ok|mismatch', x))[:300] or o[-200:]
    return None, ''
def simulate(d):
    rc, o = sh('OPT=-O1 ./build.sh sim.cpp %s/sim %s/knob' % (d, d), HERE)
    if rc: return {'build': o[-300:]}
    res = {}
    for name, args in (('random', 'random 1 6000'), ('everycut', 'everycut 1 60'), ('noclock', 'random 50001 3000 noclock noversions poison'), ('flash', 'random 70001 2000 flash'), ('long', 'random 90001 150 long poison')):
        rc, o = sh('%s/sim %s' % (d, args), d, {'NOSHORT': '1'}, 400)
        res[name] = {m.group(2): int(m.group(1)) for m in re.finditer(r'^ +(\d+) x (.*)$', o, re.M)} if rc < 2 else {'crash or timeout': rc, 'tail': o[-200:]}
    return res
def main():
    only = sys.argv[sys.argv.index('--only') + 1] if '--only' in sys.argv else ''
    ids = [a for a in sys.argv[1:] if a[0] != '-' and a not in ('shipped', 'sim')]
    os.makedirs(OUT, exist_ok=True)
    todo = [('base', None, '', '', 'no change')] + M if not ids else [m for m in [('base', None, '', '', 'no change')] + M if m[0] in ids]
    for (i, f, a, b, what) in todo:
        d = OUT + '/' + i; shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
        for x in ('knob', 'ref', 'tools'): shutil.copytree(REPO + '/' + x, d + '/' + x)
        for x in ('ui-shot.sh', 'nav-diff.sh'):   # my own folders in /tmp
            p = d + '/tools/host/' + x; s = open(p).read(); s = s.replace('/tmp/knob-ui-build', '/tmp/r2-ui-build').replace('/tmp/knob-nav-diff', d + '/nav-diff'); open(p, 'w').write(s)
        if f:
            p = d + '/' + f; s = open(p).read(); n = s.count(a)
            if n != 1: print(i, 'NOT APPLIED: found', n, 'times'); continue
            open(p, 'w').write(s.replace(a, b))
        r = {'id': i, 'what': what, 'file': f}; t0 = time.time()
        if only != 'sim':
            if f: r['shipped'], r['how'] = shipped(d, f)
            else: r['shipped'], r['how'] = None, 'not run'
        if only != 'shipped': r['sim'] = simulate(d)
        r['s'] = round(time.time() - t0)
        open(OUT + '/results.jsonl', 'a').write(json.dumps(r) + '\n')
        print(i, what, '| shipped:', r.get('shipped') or ('SURVIVES' if only != 'sim' else '-'), r.get('how', '')[:160], '| sim:', json.dumps(r.get('sim', ''))[:700], '|', r['s'], 's', flush=True)
        shutil.rmtree(d, ignore_errors=True)
main()
