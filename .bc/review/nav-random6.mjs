// Random walk through nav.ts (spec 1.3, version 6) beside a model of its own: the rows, what needs a look, what was told, the messages that stand, and a host that behaves as the spec says (F4, 3.3).
// Asked after every step: is every refused entry and every refused cancel still in Last, marked and counted; does only the right input remove, cancel or store, and only what the screen names; does an answer ever replace a screen it may not;
// is each refusal told once, and does its message stand until a hand touches the knob; do the hands do nothing for READ_MS and exactly the right thing after it; does the cap drop only old plain rows.
// Beside the spec: an input that a person began before he could see that the screen had changed by itself (250 ms), and what it did.
// Run: node .bc/review/nav-random6.mjs [steps] [seed]   NAV_TS: another nav.ts. KEEPER=1: few cancels, so the cap of 60 works. RAW=1: also answers that nobody asked for. Nobody touches the knob for minutes now and then, and the clock is put back now and then.
import { createRequire } from "node:module"; import { join } from "node:path"; import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, ""); process.chdir(REPO);
const { createJiti } = createRequire(join(REPO, "package.json"))("jiti"); const jiti = createJiti(import.meta.url, { alias: { "@": `${REPO}/src` }, interopDefault: true });
const N = await jiti.import(process.env.NAV_TS ?? `${REPO}/src/lib/knob/nav.ts`), { buildMenu } = await jiti.import(`${REPO}/src/lib/knob/menu.ts`), { emptyRecord } = await jiti.import(`${REPO}/src/lib/anaes-record/model.ts`);
const STEPS = Number(process.argv[2] ?? 300000), READ = 1000, QUIET = 1500, IDLE = 60000, SEE = 250; let s = Number(process.argv[3] ?? 1) >>> 0;
const rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (a, b) => a + Math.floor(rand() * (b - a + 1)), pick = (l) => l[Math.floor(rand() * l.length)];
const card = (techniques) => ({ technique: { data: { techniques }, confirmed: true, by: "x", at: "2026-12-25T06:00:00Z" } }), rec = (id, more = {}) => ({ ...emptyRecord(id), ...more });
const LABELS = { A: "OT case A", B: "OT case B" };
const MENUS = [buildMenu("A", LABELS.A, rec("A")), buildMenu("A", LABELS.A, rec("A", { setup: card(["spinal"]) })), buildMenu("A", LABELS.A, rec("A", { signed: { by: "x", at: "2026-12-25T06:00:00Z" } })), buildMenu("B", LABELS.B, rec("B")), buildMenu("B", LABELS.B, rec("B", { setup: card(["epidural"]) }))];
const REASONS = { case_closed: "case closed", record_signed: "record signed", "Some sentence.": "Some sentence.", "two\nlines\tand a tab": "two lines and a tab", "": "refused" }; const errorOf = () => pick([...Object.keys(REASONS), undefined]); const words = (e) => (e === undefined ? "refused" : REASONS[e]);
let now = Date.parse("2026-12-25T06:00:00Z"), S = N.initial(MENUS[0], { seq: 0 }), rows = [], steps = 0, queue = [], trace = [];
/** Model rows, newest first: { seq, c, text, line, clock, label, status, undone, stands, why, told }. Host: what the knob's own memory holds. */
const host = new Map(); let toAnswer = [], cursorSeq, most = 0, mostRows = 0, auto = { at: -1e15, from: null };
const look = (r) => !r.undone && (r.status === "held" || r.stands !== null), rowOf = (seq) => rows.find((r) => r.seq === seq);
const lastOf = () => [...rows.filter(look), ...rows.filter((r) => !look(r) && !r.undone && r.c === S.menu.caseId).slice(0, 5)];
const ending = () => { const l = rows.filter(look), h = l.filter((r) => r.status === "held").length; return !l.length ? "" : ` · ${l.length} ${h === l.length ? "not sent" : h ? "to check" : "not undone"}`; };
const bad = {}, seen = {}; const fault = (what, more) => { (bad[what] ??= { n: 0, first: { more, trace: trace.slice(-8) } }).n++; }; const count = (k) => { seen[k] = (seen[k] ?? 0) + 1; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b), screenOf = (mode) => N.screen({ ...S, mode });
const HOST = ["ack", "undo_ack", "menu", "no_case", "tick"], CASEROW = "Kept in Case, Last 5 entries";
/** The words of a message for one row, as the spec has them. */
const wordsOf = (r) => r.status === "held" ? { text: "Not sent", body: `${r.text}\n${r.c !== onScreen(S) ? `Case: ${r.label}` : CASEROW}\nReason: ${words(r.why)}` } : { text: "Not undone", body: `${r.text}\nReason: ${r.stands}\nCase: ${r.label}` };
const onScreen = (st) => (st.noCase ? null : st.menu.caseId);
let hand; const quiet = () => hand === undefined || hand > now || now - hand >= QUIET, left = (m) => hand !== undefined && now - hand >= IDLE && (m.kind === "list" || m.kind === "last" || (m.kind === "held" && (m.since === undefined || hand >= m.since + READ)));
const cameUp = (m) => (m.kind === "notice" ? m.until_ms - (m.body === undefined ? 3000 : 10000) : m.kind === "result" && m.result === "refused" ? m.until_ms - 10000 : m.kind === "held" ? m.since : undefined);
const homeAt = (i) => ({ kind: "home", i: Math.max(0, Math.min(i, S.menu.home.length - 1)) });
/** What the hands do on a message once READ_MS is over: the mode after it. `undefined`: this model does not say (not a message). */
function handsOn(m, input) {
  const id = input.type === "swipe" ? `swipe ${input.dir}` : input.type === "button" ? `button ${input.id}` : input.type;
  if (m.kind === "notice") return homeAt(m.i ?? S.sec);
  if (m.kind === "result" && m.result === "refused") { const r = rowOf(m.entrySeq); return id === "hold" ? (r && r.status === "held" && !r.undone ? { kind: "held", seq: m.entrySeq } : homeAt(S.sec)) : ["turn", "press", "tap", "swipe right"].includes(id) ? homeAt(S.sec) : m; }
  if (m.kind === "held") return id === "hold" || (id === "button undo" && !!m.arm && now < m.arm) || ["press", "turn", "swipe right", "button keep"].includes(id) ? { kind: "last", i: 0 } : id === "button undo" ? { ...m, arm: now + 3000 } : m;
}

function feed(input) {
  steps++; const before = S, m = before.mode, scr = N.screen(before), hands = !HOST.includes(input.type), looked = rows.filter(look).length; const r = N.step(before, input, now); S = r.state; const e = r.effect, after = S.mode;
  trace.push(`${JSON.stringify(input.type === "menu" ? { type: "menu", c: input.menu.caseId, signed: input.menu.signed } : input)} ${m.kind}>${after.kind}${e ? ` ${JSON.stringify(e).slice(0, 60)}` : ""}`); if (trace.length > 40) trace.shift();
  // ---- a fresh message is deaf to the hands, and to nothing else
  const up = cameUp(m), long = input.type === "hold" || input.type === "touchHold" ? 1000 : 0;
  if (hands) { hand = now; if (S.hand !== now) fault("a hand that is not noted"); } else if (S.hand !== hand) fault("`hand` moved without a hand");
  const noHands = ({ hand: _h, ...rest }) => rest; if (hands && up !== undefined && now >= up && now - long < up + READ) { if (e || S.mode !== m || S.done !== before.done || !same(noHands(S), noHands(before))) fault("an input under a fresh message did something", { m, input }); count(`ignored under a fresh ${m.kind}`); return; }
  // ---- effects: what stores, cancels, removes
  if (hands && e && now - long - SEE < auto.at) count(`BEGAN BEFORE THE CHANGE WAS SEEN: ${input.type} on ${auto.from} > ${m.kind}${m.kind === "result" ? ` ${m.result}` : ""}, effect ${"undo" in e ? `undo of a ${rowOf(e.undo)?.status} entry` : Object.keys(e)[0]}`);
  if (e && "store" in e) {
    const okInput = (m.kind === "confirm" || m.kind === "offset") && (input.type === "press" || (input.type === "button" && input.id === "save")); if (!okInput) fault("a store from another screen or input", { m: m.kind, input });
    if (before.noCase) fault("a store with no active case"); if (e.store.caseId !== before.menu.caseId) fault("a store for another case than the one on screen"); if (e.store.line !== scr.value) fault("a store of another line than the one on screen", { line: e.store.line, value: scr.value });
    if (m.kind === "offset" && e.store.t_offset_min !== before.menu.offsets[m.i]) fault("a store with another time than the one on screen");
    count("stored"); const clock = N.clockOf(now - e.store.t_offset_min * 60000, 330); rows.unshift({ seq: e.store.seq, c: before.menu.caseId, text: `${clock} ${e.store.line}`, line: e.store.line, clock, label: before.menu.case.label, status: "queued", undone: false, stands: null, why: undefined, told: false });
    let plain = 0; rows = rows.filter((x) => x.status !== "saved" || x.undone || x.stands !== null || ++plain <= 60); // the cap of the spec
    host.set(e.store.seq, { phase: "waiting", sent: false, flying: false, undo: null });
  } else if (e && "undo" in e) {
    const r0 = rowOf(e.undo), named = m.kind === "result" ? m.entrySeq : m.seq; if (named !== e.undo) fault("an undo of another entry than the one on screen");
    if (!r0 || !scr.value?.includes(r0.line)) fault("an undo of an entry that the screen does not name", { value: scr.value, line: r0?.line }); if (r0?.undone) fault("an undo of an entry that is undone already");
    const isHeld = r0?.status === "held", right = m.kind === "cancel" ? input.type === "press" || (input.type === "button" && input.id === "cancel") : m.kind === "held" || (m.kind === "result" && m.result !== "refused" && now < m.until_ms) ? input.type === "hold" || (input.type === "button" && input.id === "undo" && !!m.arm && now < m.arm) : false;
    if (!right) fault("an undo by an input that may not", { m, input }); if (isHeld && m.kind !== "held") fault("a held entry removed on another screen than its own", { m: m.kind });
    count(isHeld ? "held entry removed by the person" : "entry cancelled by the person"); if (r0) r0.undone = true; if (!host.has(e.undo)) host.set(e.undo, { phase: "stored", sent: true, flying: false, undo: null }); const h = host.get(e.undo); h.undo = "wanted"; if (h.phase !== "stored" && !h.flying && (h.phase === "refused" || !h.sent)) { h.gone = true; toAnswer.push({ type: "undo_ack", seq: e.undo, ok: true }); }
  } else if (e && "seen" in e) {
    const r0 = rowOf(e.seen); if (m.kind !== "last" || !["press", "tap"].includes(input.type)) fault("`seen` from another screen"); if (!r0 || r0.stands === null) fault("`seen` for a row that has no refused cancel");
    if (r0) { const w = wordsOf(r0); if (!same(after, { kind: "notice", text: w.text, body: w.body, until_ms: now + 10000 })) fault("a refused cancel opened: another notice than the spec's", { after, w }); r0.stands = null; r0.told = false; } count("refused cancel opened");
  }
  // ---- what the hands may do on a message
  if (hands) { const want = handsOn(m, input); if (want !== undefined && !same(want, after)) fault("the hands on a message led elsewhere", { m, input, want, after }); if (m.kind === "notice" && e) fault("an input on a message had an effect"); if (m.kind === "notice" || (m.kind === "result" && m.result === "refused")) count("message left by a hand"); }
  // ---- the model follows the input
  const outOfDate = () => m.kind === "notice" && m.i !== undefined && (rows.filter(look).length < looked || onScreen(before) !== onScreen(S));
  const retold = () => { for (const x of rows) if (look(x)) x.told = false; if (!same(after, homeAt(m.i))) fault("a message that is out of date stays, or goes elsewhere", { m, after }); count("message out of date taken away"); };
  if (input.type === "ack") {
    const r0 = rowOf(input.seq), watched = (m.kind === "result" && m.entrySeq === input.seq) || ((m.kind === "held" || m.kind === "cancel") && m.seq === input.seq);
    if (r0) { r0.ids = input.ids ?? r0.ids; r0.status = input.ok ? "saved" : "held"; r0.why = input.ok ? undefined : input.error; r0.told = !input.ok && (watched || r0.told); }
    let want = m;
    if (watched && m.kind === "result") want = input.ok ? { ...m, result: "saved", ids: input.ids ?? m.ids, ...(m.result === "refused" ? { until_ms: now + 10000, calm: undefined, arm: undefined } : {}) } : m.result === "refused" ? m : { ...m, result: "refused", until_ms: now + 10000 };
    if (watched && m.kind === "cancel" && !input.ok) want = { kind: "held", seq: m.seq, since: now };
    if (watched && m.kind === "held" && input.ok && r0) want = { kind: "result", result: "saved", line: r0.line, clock: r0.clock, ids: input.ids ?? r0.ids, entrySeq: r0.seq, until_ms: now + 10000 };
    const flat = (x) => JSON.stringify(Object.entries(x).filter(([, v]) => v !== undefined).sort()); if (outOfDate()) retold(); else if (!(m.kind === "last" && after.kind === "last") && flat(want) !== flat(after)) fault("an answer led to another screen than the spec's", { m, want, after });
    if (!input.ok && watched && r0 && !r0.undone) { const v = N.screen(S); if (v.title !== "Not sent" || !v.value.includes(r0.text) || !v.value.includes(`Reason: ${words(input.error)}`)) fault("a refusal counted as told, but the screen does not say it", { v, r0 }); count("refusal seen at once"); }
  } else if (input.type === "undo_ack") {
    const r0 = rowOf(input.seq); if (r0 && (r0.undone || (input.ok && r0.stands !== null && r0.status !== "held"))) { if (input.ok) rows = rows.filter((x) => x !== r0); else { r0.undone = false; if (r0.status !== "held") { r0.stands = words(input.error); r0.told = false; count("cancel refused"); } } }
    if (outOfDate()) retold(); else if (!(m.kind === "last" && after.kind === "last") && !same(m, after)) fault("the answer for a cancel changed a screen", { from: m, to: after });
  } else if (input.type === "menu" || input.type === "no_case") {
    if (outOfDate()) retold(); else if (["notice", "result", "held"].includes(m.kind) && !same(m, after)) fault("a menu or no_case changed a message", { m, after });
    if (after.kind === "notice" && m.kind !== "notice" && after.until_ms !== now + 3000) fault("the notice of a case change has another time", { after });
  } else if (input.type === "tick") {
    const news = rows.filter((x) => look(x) && !x.told); let want = m;
    if (m.kind === "home" && news.length && !quiet()) count("Home waits for quiet hands");
    else if (left(m) && news.length) { want = homeAt(S.sec); count(`a ${m.kind} left for a minute goes Home`); }
    else if (m.kind === "home" && news.length) { const w = news.length === 1 ? wordsOf(news[0]) : { text: `${news.length} entries to check`, body: "See Case, Last 5 entries" }; want = { kind: "notice", text: w.text, body: w.body, until_ms: now + 10000, i: m.i }; for (const x of news) x.told = true; count(news.length === 1 ? "Home told one" : "Home told several"); }
    else if (m.kind === "notice" && now >= m.until_ms) want = m.i === undefined ? homeAt(S.sec) : { ...m, calm: true };
    else if (m.kind === "result" && now >= m.until_ms) want = m.result === "refused" ? { ...m, calm: true } : homeAt(S.sec);
    else if ((m.kind === "result" || m.kind === "held") && m.arm && now >= m.arm) want = { ...m, arm: null };
    if (!same(want, after)) fault("a tick led to another screen than the spec's", { m, want, after }); if (after.calm && !m.calm) count("message became calm");
  }
  if (!hands && !same(m, after) && (m.kind !== "last" || after.kind !== "last") && (m.kind !== after.kind || m.result !== after.result || m.kind === "home")) auto = { at: now, from: `${m.kind}${m.kind === "result" ? ` ${m.result}` : ""}` };
  if (hands && !same(m, after)) auto = { at: -1e15, from: null }; // the person changed the screen himself: what follows is no longer aimed at the one before
  if (hands && m.kind === "last" && ["press", "tap"].includes(input.type) && ["held", "cancel"].includes(after.kind)) { const shown = lastOf()[input.type === "tap" ? input.index : m.i]; if (shown?.seq !== after.seq) fault("the screen of another row"); const r0 = rowOf(after.seq); if (after.kind === "held" && r0) r0.told = true; if (after.since !== undefined) fault("a held screen that a person opened is deaf"); }
  // ---- Last: every row that needs a look, marked, first; then at most 5 of the case; the words of the title and of the Case row
  const want = lastOf(), got = []; mostRows = Math.max(mostRows, rows.length); most = Math.max(most, want.filter(look).length); for (let i = 0; i < Math.max(want.length, 1); i++) { const v = screenOf({ kind: "last", i }); const it = v.items.find((x) => x.selected); if (it) got.push({ text: it.text, held: !!it.held, hint: v.hint }); if (i === 0 && v.title !== `Last entries${ending()}`) fault("the title of Last", { got: v.title, want: `Last entries${ending()}` }); }
  const need = want.length ? want.map((x) => ({ text: x.text, held: look(x), hint: x.status === "held" ? "not sent · press: open" : x.stands !== null ? "not undone · press: open" : x.status === "queued" ? "waiting · press: choose" : "press: choose · hold: leave" })) : null;
  if (need && !same(got, need)) fault("the rows of Last", { got, need }); if (!need && got[0]?.text !== "None yet") fault("the rows of Last when empty", { got });
  const caseRow = screenOf({ kind: "list", path: ["case"], i: 2 }).items.map((x) => x.text); if (!caseRow.includes(`Last 5 entries${ending()}`)) fault("the row that opens Last", { caseRow, want: ending() });
  if (["ack", "undo_ack", "menu"].includes(input.type) && m.kind === "last" && after.kind === "last") { const at = want.findIndex((x) => x.seq === cursorSeq); if (at >= 0 && after.i !== at) fault("the cursor of Last left its entry"); if (at < 0 && want.length && !want[after.i]) fault("the cursor of Last is past the end"); }
  if (after.kind === "last") cursorSeq = want[after.i]?.seq; const v = N.screen(S);
  // ---- the words and the ring of the screen that shows now
  if (after.kind === "notice") { if (v.ring !== (after.body === undefined ? "amber" : after.calm ? null : "red") || v.title !== after.text || v.value !== after.body) fault("the look of a notice", { v, after }); }
  if (after.kind === "result" && after.result === "refused") { const r0 = rowOf(after.entrySeq); if (v.title !== "Not sent" || v.ring !== (after.calm ? null : "red") || (r0 && r0.status === "held" && !r0.undone && v.value !== wordsOf(r0).body) || v.buttons.length) fault("the look of a refused Result", { v, after, r0 }); }
  if (after.kind === "result" && after.result !== "refused" && v.ring !== (after.result === "saved" ? "green" : "amber")) fault("the ring of a Result", { v });
  if (after.kind === "held") { const r0 = rowOf(after.seq); if (!r0 || r0.status !== "held" || r0.undone) fault("the held screen of an entry that is not held", { r0 }); else if (v.title !== "Not sent" || v.value !== `${r0.text}\nReason: ${words(r0.why)}\nCase: ${r0.label}`) fault("the words of the held screen", { v: v.value, r0 }); }
  if (after.kind === "cancel") { const r0 = rowOf(after.seq); if (!r0 || r0.undone || v.value !== r0.text) fault("the Cancel screen names another entry or none", { r0, v: v.value }); if (S.noCase) fault("the Cancel screen with no active case"); }
  if (S.done.length !== rows.length || S.done.some((d, k) => d.seq !== rows[k].seq || !!d.told !== rows[k].told || d.undone !== rows[k].undone || (d.stands ?? null) !== rows[k].stands || d.status !== rows[k].status)) fault("the rows differ from the model", { nav: S.done.map((d) => `${d.seq} ${d.status} ${!!d.told}`).slice(0, 6), model: rows.map((d) => `${d.seq} ${d.status} ${d.told}`).slice(0, 6) });
}
/** What the host does now and then: send, answer, answer a cancel. */
function hostStep() {
  const list = [...host].filter(([, h]) => !h.gone); if (toAnswer.length && rand() < 0.6) { const a = toAnswer.shift(); host.delete(a.seq); return feed(a); }
  if (!list.length) return; const busy = list.filter(([, h]) => h.flying || h.undo === "wanted" || h.phase === "waiting" || (h.phase === "refused" && rand() < 0.1)); const [seq, h] = pick(busy.length ? busy : list);
  if (h.flying) { const r = rand(); if (r < 0.2) { h.flying = false; return; } h.flying = false; const ok = r < 0.45; if (ok) { h.phase = "stored"; return feed({ type: "ack", seq, ok: true, ids: ["x"] }); } if (h.undo === "wanted") { h.gone = true; host.delete(seq); return feed({ type: "undo_ack", seq, ok: true }); } h.phase = "refused"; const error = errorOf(); return feed({ type: "ack", seq, ok: false, ...(error === undefined ? {} : { error }) }); }
  if (h.phase === "stored") { if (h.undo === "wanted") { h.undo = null; const ok = rand() < 0.4; if (ok) host.delete(seq); else if (rand() < 0.15) toAnswer.push({ type: "undo_ack", seq, ok: true }); const error = errorOf(); return feed({ type: "undo_ack", seq, ok, ...(ok || error === undefined ? {} : { error }) }); } if (rand() < 0.05) host.delete(seq); return; }
  h.flying = true; h.sent = true;
}
/** The path from Home to Last, one input at a time, so that answers can come in between. */
const wayToLast = () => { const n = S.menu.home.length, at = S.menu.home.findIndex((x) => x.id === "case"), i = S.mode.i, d = (((at - i) % n) + n) % n; return [...Array(d).fill({ type: "turn", dir: 1 }), { type: "press" }, { type: "turn", dir: 1 }, { type: "press" }]; };
function person() {
  if (queue.length) return feed(queue.shift()); const v = N.screen(S), m = S.mode;
  if (m.kind === "home" && rand() < 0.25) { queue = wayToLast(); return; }
  if (process.env.KEEPER && (m.kind === "cancel" || (m.kind === "result" && m.result !== "refused")) && rand() < 0.95) return feed({ type: "turn", dir: 1 });
  if (m.kind === "confirm" && rand() < 0.5) return feed({ type: "press" });
  const inputs = [{ type: "turn", dir: 1 }, { type: "turn", dir: -1 }, { type: "press" }, { type: "press" }, { type: "press" }, { type: "hold" }, { type: "touchHold" }, { type: "tap", index: v.items.length ? pick(v.items).index : int(0, 6) }, { type: "swipe", dir: pick(["left", "right", "up", "down"]) }];
  if (v.buttons.length) for (let k = 0; k < 4; k++) inputs.push({ type: "button", id: pick(v.buttons).id }); if (rand() < 0.05) inputs.push({ type: "button", id: pick(["save", "back", "cancel", "undo", "keep", "step:50"]) }); return feed(pick(inputs));
}
/** The knob was switched off and on: the host puts back what is in its flash (spec 3.3). Plain stored rows are gone. */
function restart() {
  count("restart"); rows = rows.filter((r) => { const h = host.get(r.seq); return r.undone || r.stands !== null || r.status === "held" || (h && h.phase === "waiting"); }); for (const r of rows) { r.told = false; r.ids = undefined; const h = host.get(r.seq); if (h) h.flying = false; }
  hand = undefined; S = N.initial(S.menu, { tzMin: 330, seq: S.seq, done: rows.map((r) => ({ seq: r.seq, caseId: r.c, line: r.line, clock: r.clock, status: r.status, undone: r.undone, label: r.label, ...(r.why !== undefined ? { error: r.why } : {}), ...(r.stands !== null ? { stands: r.stands } : {}) })) }); queue = []; trace.push("RESTART");
}
let away = 0; const back = () => { now -= int(1, 60) * 60000; auto = { at: -1e15, from: null }; count("clock put back"); trace.push("CLOCK BACK"); };
while (steps < STEPS) {
  if (rand() < 0.0004) back(); if (!away && rand() < 0.003) away = int(5, 40);
  if (away) { away--; now += pick([50, 300, 2000, 20000, 45000]); if (rand() < 0.3) hostStep(); else if (rand() < 0.05) feed({ type: "menu", menu: pick(MENUS) }); else feed({ type: "tick" }); continue; } // nobody touches the knob
  now += pick([0, 10, 60, 120, 300, 900]); const r = rand();
  if (r < 0.58) person(); else if (r < 0.76) hostStep(); else if (r < 0.9) { if (rand() < 0.15) now += int(1000, 12000); feed({ type: "tick" }); }
  else if (process.env.RAW && r < 0.92) { const seq = rows.length && rand() < 0.9 ? pick(rows).seq : int(1, 99999), ok = rand() < 0.5, error = errorOf(); feed({ type: pick(["ack", "undo_ack"]), seq, ok, ...(ok || error === undefined ? {} : { error }) }); }
  else if (r < 0.96) feed({ type: "menu", menu: rand() < 0.75 ? pick(MENUS.filter((x) => x.caseId === S.menu.caseId)) : pick(MENUS) }); else if (r < 0.985) feed({ type: "no_case" }); else if (r < (process.env.KEEPER ? 0.98502 : 0.987)) restart();
}
const early = Object.entries(seen).filter(([k]) => k.startsWith("BEGAN")); console.log(`${steps} steps, seed ${process.argv[3] ?? 1}: ${JSON.stringify(Object.fromEntries(Object.entries(seen).filter(([k]) => !k.startsWith("BEGAN"))))}; rows now ${rows.length}; at most ${most} rows that needed a look, ${mostRows} rows at all`);
for (const [k, n] of early) console.log(`  ${String(n).padStart(6)}  ${k.toLowerCase()}`);
console.log(Object.keys(bad).length ? Object.entries(bad).map(([k, v]) => `BROKEN ${k}: ${v.n} times, first ${JSON.stringify(v.first).slice(0, 1500)}`).join("\n") : "nothing broken"); process.exit(Object.keys(bad).length ? 1 : 0);
