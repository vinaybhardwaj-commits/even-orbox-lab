// Random walk through nav.ts (spec 1.3, version 4) beside a model of its own: the rows, what needs a look, what was told, and a host that behaves as the spec says (F4, 3.3).
// Asked after every step: is every refused entry and every refused cancel still in Last, marked and counted; does only the right input remove, cancel or store, and only what the screen names; does an answer ever replace a screen it may not;
// is each refusal told once; does the cursor stay on its entry; does the cap drop only old plain rows.
// Run: node .bc/review/nav-random.mjs [steps] [seed]   (NAV_TS: another nav.ts; KEEPER=1: few cancels, so the cap of 60 works; RAW=1: also answers that nobody asked for; FIXED=1: the model with the changes of proposed.patch)
import { createRequire } from "node:module"; import { join } from "node:path"; import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, ""); process.chdir(REPO);
const { createJiti } = createRequire(join(REPO, "package.json"))("jiti"); const jiti = createJiti(import.meta.url, { alias: { "@": `${REPO}/src` }, interopDefault: true });
const N = await jiti.import(process.env.NAV_TS ?? `${REPO}/src/lib/knob/nav.ts`), { buildMenu } = await jiti.import(`${REPO}/src/lib/knob/menu.ts`), { emptyRecord } = await jiti.import(`${REPO}/src/lib/anaes-record/model.ts`);
const FIXED = !!process.env.FIXED, STEPS = Number(process.argv[2] ?? 300000); let s = Number(process.argv[3] ?? 1) >>> 0;
const rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (a, b) => a + Math.floor(rand() * (b - a + 1)), pick = (l) => l[Math.floor(rand() * l.length)];
const card = (techniques) => ({ technique: { data: { techniques }, confirmed: true, by: "x", at: "2026-12-25T06:00:00Z" } }), rec = (id, more = {}) => ({ ...emptyRecord(id), ...more });
const LABELS = { A: "OT case A", B: "OT case B" };
const MENUS = [buildMenu("A", LABELS.A, rec("A")), buildMenu("A", LABELS.A, rec("A", { setup: card(["spinal"]) })), buildMenu("A", LABELS.A, rec("A", { signed: { by: "x", at: "2026-12-25T06:00:00Z" } })), buildMenu("B", LABELS.B, rec("B")), buildMenu("B", LABELS.B, rec("B", { setup: card(["epidural"]) }))];
const REASONS = { case_closed: "case closed", record_signed: "record signed", "Some sentence.": "Some sentence.", "two\nlines\tand a tab": "two lines and a tab", "": "refused" }; const errorOf = () => pick([...Object.keys(REASONS), undefined]); const words = (e) => (e === undefined ? "refused" : REASONS[e]);
let now = Date.parse("2026-12-25T06:00:00Z"), S = N.initial(MENUS[0], { seq: 0 }), rows = [], steps = 0, queue = [], trace = [];
/** Model rows, newest first: { seq, c, text, label, status, undone, stands, why, told }. Host: what the knob's own memory holds. */
const host = new Map(); let toAnswer = [];
const look = (r) => !r.undone && (r.status === "held" || r.stands !== null), rowOf = (seq) => rows.find((r) => r.seq === seq);
const lastOf = () => [...rows.filter(look), ...rows.filter((r) => !look(r) && !r.undone && r.c === S.menu.caseId).slice(0, 5)];
const ending = () => { const l = rows.filter(look), h = l.filter((r) => r.status === "held").length; return !l.length ? "" : ` · ${l.length} ${h === l.length ? "not sent" : h ? "to check" : "not undone"}`; };
const bad = {}, seen = {}; const fault = (what, more) => { (bad[what] ??= { n: 0, first: { more, trace: trace.slice(-8) } }).n++; }; const count = (k) => { seen[k] = (seen[k] ?? 0) + 1; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const screenOf = (mode) => N.screen({ ...S, mode });

function feed(input) {
  steps++; const before = S, m = before.mode, scr = N.screen(before); const r = N.step(before, input, now); S = r.state; const e = r.effect; trace.push(`${JSON.stringify(input.type === "menu" ? { type: "menu", c: input.menu.caseId, signed: input.menu.signed } : input)} ${m.kind}>${S.mode.kind}${e ? ` ${JSON.stringify(e).slice(0, 60)}` : ""}`); if (trace.length > 40) trace.shift();
  if (FIXED && !["ack", "undo_ack", "menu", "no_case", "tick"].includes(input.type) && ((m.kind === "notice" && m.body !== undefined) || (m.kind === "result" && m.result === "refused")) && now < m.until_ms - 10000 + 700) { if (e || !same(m, S.mode) || !same(before.done, S.done)) fault("an input in the first 700 ms of a red message did something"); count("input ignored under a fresh red message"); return; }
  const hands = !["ack", "undo_ack", "menu", "no_case", "tick"].includes(input.type), after = S.mode;
  // ---- effects: what stores, cancels, removes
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
    const isHeld = r0?.status === "held", right = m.kind === "cancel" ? input.type === "press" || (input.type === "button" && input.id === "cancel") : (m.kind === "held" || m.kind === "result") ? input.type === "hold" || (input.type === "button" && input.id === "undo" && !!m.arm && now < m.arm) : false;
    if (!right) fault("an undo by an input that may not", { m: m.kind, input }); if (isHeld && m.kind !== "held") fault("a held entry removed on another screen than its own", { m: m.kind }); if (isHeld && ["press", "turn", "tap", "swipe", "touchHold", "tick"].includes(input.type)) fault("a held entry removed by a press or a touch");
    count(isHeld ? "held entry removed by the person" : "entry cancelled by the person"); if (r0) r0.undone = true; if (!host.has(e.undo)) host.set(e.undo, { phase: "stored", sent: true, flying: false, undo: null }); const h = host.get(e.undo); if (h) { h.undo = "wanted"; if (h.phase !== "stored" && !h.flying && (h.phase === "refused" || !h.sent)) { h.gone = true; toAnswer.push({ type: "undo_ack", seq: e.undo, ok: true }); } }
  } else if (e && "seen" in e) {
    const r0 = rowOf(e.seen); if (m.kind !== "last" || !["press", "tap"].includes(input.type)) fault("`seen` from another screen"); if (!r0 || r0.stands === null) fault("`seen` for a row that has no refused cancel");
    const v = N.screen(S); if (after.kind !== "notice" || v.title !== "Not undone" || !v.value.includes(r0.text) || !v.value.includes(`Reason: ${r0.stands}`)) fault("a refused cancel opened without its words", { v }); if (r0) { r0.stands = null; r0.told = false; } count("refused cancel opened");
  }
  // ---- the model follows the input
  const looked = rows.filter(look).length;
  if (input.type === "ack") {
    const r0 = rowOf(input.seq), watched = (m.kind === "result" && m.entrySeq === input.seq) || ((m.kind === "held" || m.kind === "cancel") && m.seq === input.seq);
    if (r0) { r0.status = input.ok ? "saved" : "held"; r0.why = input.ok ? undefined : input.error; r0.told = !input.ok && (watched || r0.told); }
    if (!input.ok && watched && r0 && !r0.undone) { const v = N.screen(S); if (v.title !== "Not sent" || !v.value.includes(r0.text) || !v.value.includes(`Reason: ${words(input.error)}`)) fault("a refusal counted as told, but the screen does not say it", { v, r0 }); count("refusal seen at once"); }
    const stale = FIXED && m.kind === "notice" && m.i !== undefined && rows.filter(look).length < looked; if (stale) { if (after.kind !== "home") fault("a message that is out of date stays"); for (const x of rows) if (look(x)) x.told = false; count("message out of date taken away"); }
    if (!stale && !watched && !(m.kind === "last" && after.kind === "last") && !same(m, after)) fault("an answer changed a screen that is not its own", { from: m, to: after });
    if (watched && !same(m, after) && !["result", "held"].includes(after.kind)) fault("an answer led to a strange screen", { from: m, to: after });
  } else if (input.type === "undo_ack") {
    const r0 = rowOf(input.seq); if (r0?.undone || (FIXED && input.ok && r0 && r0.stands !== null && r0.status !== "held")) { if (input.ok) rows = rows.filter((x) => x !== r0); else { r0.undone = false; if (r0.status !== "held") { r0.stands = words(input.error); r0.told = false; count("cancel refused"); } } }
    const stale = FIXED && m.kind === "notice" && m.i !== undefined && rows.filter(look).length < looked; if (stale) { if (after.kind !== "home") fault("a message that is out of date stays"); for (const x of rows) if (look(x)) x.told = false; count("message out of date taken away"); }
    if (!stale && !(m.kind === "last" && after.kind === "last") && !same(m, after)) fault("the answer for a cancel changed a screen", { from: m, to: after });
  } else if (input.type === "tick") {
    const news = rows.filter((x) => look(x) && !x.told);
    if (m.kind === "home") { if (news.length) { const v = N.screen(S); if (after.kind !== "notice" || after.body === undefined) fault("Home did not tell"); else if (news.length === 1 ? !(v.value.includes(news[0].text) && v.value.includes("Reason: ")) : v.title !== `${news.length} entries to check`) fault("Home told something else", { v, n: news.length }); if (v.ring !== "red") fault("Home told without the red ring"); for (const x of news) x.told = true; count(news.length === 1 ? "Home told one" : "Home told several"); } else if (after.kind !== "home" || after.i !== m.i) fault("a tick changed Home for nothing"); }
    else if (["confirm", "offset", "list", "last", "cancel"].includes(m.kind) && !same(m, after)) fault("a tick changed a screen where the person works", { from: m, to: after });
    if (m.kind === "notice" && after.kind === "home" && m.i !== undefined && after.i !== Math.min(m.i, S.menu.home.length - 1)) fault("Home came back with another cursor", { m, after });
  }
  if (hands && m.kind === "last" && ["press", "tap"].includes(input.type) && after.kind === "held") { const r0 = rowOf(after.seq); if (r0) r0.told = true; const shown = lastOf()[input.type === "tap" ? input.index : m.i]; if (shown?.seq !== after.seq) fault("the held screen of another row"); }
  if (hands && m.kind === "last" && ["press", "tap"].includes(input.type) && after.kind === "cancel" && lastOf()[input.type === "tap" ? input.index : m.i]?.seq !== after.seq) fault("the Cancel screen of another row");
  if (hands && !same(m, after) && ((m.kind === "notice" && m.body !== undefined) || (m.kind === "result" && m.result === "refused"))) { const stood = now - (m.until_ms - 10000); count(stood < 250 ? "red message wiped away in under 250 ms" : stood < 700 ? "red message wiped away in 250 to 700 ms" : "red message left after 700 ms"); }
  if (m.kind === "notice" && hands && (after.kind !== "home" || e)) fault("an input on a message did more than leave it");
  // ---- Last: every row that needs a look, marked, first; then at most 5 of the case; the words of the title and of the Case row
  const want = lastOf(), got = []; for (let i = 0; i < Math.max(want.length, 1); i += 1) { const v = screenOf({ kind: "last", i }); const it = v.items.find((x) => x.selected); if (it) got.push({ text: it.text, held: !!it.held, hint: v.hint }); if (i === 0 && v.title !== `Last entries${ending()}`) fault("the title of Last", { got: v.title, want: `Last entries${ending()}` }); }
  mostRows = Math.max(mostRows, rows.length); most = Math.max(most, want.filter(look).length); const need = want.length ? want.map((x) => ({ text: x.text, held: look(x), hint: x.status === "held" ? "not sent · press: open" : x.stands !== null ? "not undone · press: open" : x.status === "queued" ? "waiting · press: choose" : "press: choose · hold: leave" })) : null;
  if (need && !same(got, need)) fault("the rows of Last", { got, need }); if (!need && got[0]?.text !== "None yet") fault("the rows of Last when empty", { got });
  const caseRow = screenOf({ kind: "list", path: ["case"], i: 2 }).items.map((x) => x.text); if (!caseRow.includes(`Last 5 entries${ending()}`)) fault("the row that opens Last", { caseRow, want: ending() });
  if (["ack", "undo_ack", "menu"].includes(input.type) && m.kind === "last" && after.kind === "last") { const seq = cursorSeq; const at = want.findIndex((x) => x.seq === seq); if (at >= 0 && after.i !== at) fault("the cursor of Last left its entry", { was: seq, now: want[after.i]?.seq }); if (at < 0 && want.length && !want[after.i]) fault("the cursor of Last is past the end"); }
  if (after.kind === "last") cursorSeq = want[after.i]?.seq; const v = N.screen(S);
  if (after.kind === "held") { const r0 = rowOf(after.seq); if (!r0 || r0.status !== "held" || r0.undone) fault("the held screen of an entry that is not held", { r0 }); else if (v.title !== "Not sent" || v.value !== `${r0.text}\nReason: ${words(r0.why)}\nCase: ${r0.label}`) fault("the words of the held screen", { v: v.value, r0 }); }
  if (after.kind === "cancel") { const r0 = rowOf(after.seq); if (!r0 || r0.undone || v.value !== r0.text) fault("the Cancel screen names another entry or none", { r0, v: v.value }); if (S.noCase) fault("the Cancel screen with no active case"); }
  if (rows.filter((x) => x.status === "saved" && !x.undone && x.stands === null).length > 61 + 400) fault("the rows grow"); if (S.done.length !== rows.length) fault("rows were dropped or kept against the spec", { nav: S.done.length, model: rows.length });
}
let cursorSeq, most = 0, mostRows = 0;
/** What the host does now and then: send, answer, answer a cancel. */
function hostStep() {
  const list = [...host].filter(([, h]) => !h.gone); if (toAnswer.length && rand() < 0.6) { const a = toAnswer.shift(); host.delete(a.seq); return feed(a); }
  if (!list.length) return; const busy = list.filter(([, h]) => h.flying || h.undo === "wanted" || h.phase === "waiting" || (h.phase === "refused" && rand() < 0.1)); const [seq, h] = pick(busy.length ? busy : list);
  if (h.flying) { const r = rand(); if (r < 0.2) { h.flying = false; return; } h.flying = false; const ok = r < 0.45; if (ok) { h.phase = "stored"; return feed({ type: "ack", seq, ok: true, ids: ["x"] }); } if (h.undo === "wanted") { h.gone = true; host.delete(seq); return feed({ type: "undo_ack", seq, ok: true }); } h.phase = "refused"; const error = errorOf(); return feed({ type: "ack", seq, ok: false, ...(error === undefined ? {} : { error }) }); }
  if (h.phase === "stored") { if (h.undo === "wanted") { h.undo = null; const ok = rand() < 0.4; if (ok) host.delete(seq); const error = errorOf(); return feed({ type: "undo_ack", seq, ok, ...(ok || error === undefined ? {} : { error }) }); } if (rand() < 0.05) host.delete(seq); return; }
  h.flying = true; h.sent = true;
}
/** The path from Home to Last, one input at a time, so that answers can come in between. */
const wayToLast = () => { const n = S.menu.home.length, at = S.menu.home.findIndex((x) => x.id === "case"), i = S.mode.i, d = (((at - i) % n) + n) % n; return [...Array(d).fill({ type: "turn", dir: 1 }), { type: "press" }, { type: "turn", dir: 1 }, { type: "press" }]; };
function person() {
  if (queue.length) return feed(queue.shift()); const v = N.screen(S), m = S.mode;
  if (m.kind === "home" && rand() < 0.25) { queue = wayToLast(); return; }
  if (process.env.KEEPER && (m.kind === "cancel" || (m.kind === "result" && m.result !== "refused")) && rand() < 0.95) return feed({ type: "turn", dir: 1 }); // KEEPER: a person who cancels little, so that many stored rows gather and the cap works
  if (m.kind === "confirm" && rand() < 0.5) return feed({ type: "press" });
  const inputs = [{ type: "turn", dir: 1 }, { type: "turn", dir: -1 }, { type: "press" }, { type: "press" }, { type: "press" }, { type: "hold" }, { type: "touchHold" }, { type: "tap", index: v.items.length ? pick(v.items).index : int(0, 6) }, { type: "swipe", dir: pick(["left", "right", "up", "down"]) }];
  if (v.buttons.length) for (let k = 0; k < 4; k++) inputs.push({ type: "button", id: pick(v.buttons).id }); if (rand() < 0.05) inputs.push({ type: "button", id: pick(["save", "back", "cancel", "undo", "keep", "step:50"]) }); return feed(pick(inputs));
}
/** The knob was switched off and on: the host puts back what is in its flash (spec 3.3). Plain stored rows are gone. */
function restart() {
  count("restart"); const keep = rows.filter((r) => { const h = host.get(r.seq); return r.undone || r.stands !== null || r.status === "held" || (h && h.phase === "waiting"); }); rows = keep; for (const r of rows) { r.told = false; const h = host.get(r.seq); if (h) h.flying = false; }
  S = N.initial(S.menu, { tzMin: 330, seq: S.seq, done: rows.map((r) => ({ seq: r.seq, caseId: r.c, line: r.line, clock: r.clock, status: r.status, undone: r.undone, label: r.label, ...(r.why !== undefined ? { error: r.why } : {}), ...(r.stands !== null ? { stands: r.stands } : {}) })) }); queue = []; trace.push("RESTART");
}
while (steps < STEPS) {
  now += pick([0, 10, 60, 300, 900]); const r = rand();
  if (r < 0.6) person(); else if (r < 0.78) hostStep(); else if (r < 0.9) { if (rand() < 0.15) now += int(1000, 12000); feed({ type: "tick" }); }
  else if (process.env.RAW && r < 0.92) { const seq = rows.length && rand() < 0.9 ? pick(rows).seq : int(1, 99999), ok = rand() < 0.5, error = errorOf(); feed({ type: pick(["ack", "undo_ack"]), seq, ok, ...(ok || error === undefined ? {} : { error }) }); } // RAW: answers that no request asked for
  else if (r < 0.96) feed({ type: "menu", menu: rand() < 0.75 ? pick(MENUS.filter((x) => x.caseId === S.menu.caseId)) : pick(MENUS) }); else if (r < 0.985) feed({ type: "no_case" }); else if (r < (process.env.KEEPER ? 0.98502 : 0.987)) restart();
}
console.log(`${steps} steps, seed ${process.argv[3] ?? 1}: ${JSON.stringify(seen)}; rows now ${rows.length}, of them ${rows.filter(look).length} need a look; most rows that needed a look at once: ${most}, most rows at all: ${mostRows}`);
console.log(Object.keys(bad).length ? Object.entries(bad).map(([k, v]) => `BROKEN ${k}: ${v.n} times, first ${JSON.stringify(v.first).slice(0, 1500)}`).join("\n") : "nothing broken"); process.exit(Object.keys(bad).length ? 1 : 0);
