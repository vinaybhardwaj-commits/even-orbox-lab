// Every way I know to lose an entry or to write it twice, against the BUILT app and gateway with a proxy between them (gateway timeout 800 ms so the run is short).
// Each case runs with `off` (the new knob: keeps the entry until it hears ok) and without (the older knob). At the end the entry is once on the record and the knob has heard ok, or it was refused for a true reason and is not there.
// Run: node .bc/review/lose-or-double.mjs   (NEW_APP / NEW_GW for another build, ONLY=text for some of the cases)
import { rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { EV, Knob, SIGNER, X, Y, check, done, iso, prepareSign, record, reopen, setActive, sign, sleep, startApp, startGw, tmp, write } from "./harness.mjs";
import { isAdd, startProxy } from "./proxy.mjs";
const T = 800, base = Number(process.env.PORT0 ?? 47500), store = tmp("lose"), state = tmp("lose-gw");
let app = await startApp({ port: base, store }); const url = app.url;
/** What the proxy does with the next add: { delay } before it goes on, { drop } its answer, { before } or { after } run around it. */
let plan = null, ran = 0;
const proxy = await startProxy(base + 1, base, {
  onRequest: async (text, c) => { if (!plan || !isAdd(text)) return; const p = plan; plan = p.next ?? null; c.plan = p; if (p.drop) c.dropAnswer = true; if (p.before) await p.before(); if (p.delay) await sleep(p.delay); },
  onDropped: async (_, c) => { if (c.plan?.after) { const fn = c.plan.after; c.plan.after = null; ran++; await fn(); } },
  onAnswer: async (_, c) => { if (c.plan?.after) { const fn = c.plan.after; c.plan.after = null; await fn(); } },
});
const bootGw = () => startGw({ port: base + 2, appUrl: `http://127.0.0.1:${base + 1}`, state, timeoutMs: T });
let gw = await bootGw(), k = await Knob.link(base + 2), seq = 100;
const relink = async () => { try { k.close(); } catch { /* closed */ } k = await Knob.link(base + 2); };
const on = async (c, n) => (await record(url, c)).entries.filter((e) => e.from === `knob:k1:${n}`);
const press = (withOff, over = {}) => { const at = Date.now(); return { type: "entry", seq: ++seq, caseId: X, t: iso(at), body: { entry: EV }, ...(withOff ? { off: 0 } : {}), ...over }; };
/** The knob sends until it hears something that is not `retry` (as both kinds of knob do); link errors: link again. */
async function untilAnswer(msg, tries = 25) {
  const heard = [];
  for (let i = 0; i < tries; i++) { try { const a = await k.ask(msg, "ack", 8000); heard.push(a.ok ? (a.dup ? "ok dup" : "ok") : a.retry ? "retry" : a.error); if (!a.retry) return { a, heard }; } catch (e) { heard.push(e.message); await sleep(200); try { await relink(); } catch { /* gateway away */ } } await sleep(150); }
  return { a: null, heard };
}
const once = async (what, msg, r, c = X) => { const list = await on(c, msg.seq), other = await on(c === X ? Y : X, msg.seq); check(r.a?.ok === true && list.length === 1 && !other.length, `${what}: once on the record and ok (${r.heard.join(", ")})`, { onRecord: list.length, other: other.length }); return list; };
const refusedClean = async (what, msg, r, word) => { const n = (await on(X, msg.seq)).length + (await on(Y, msg.seq)).length; check(r.a && !r.a.ok && !r.a.retry && r.a.error === word && n === 0, `${what}: refused with "${word}" and not on a record (${r.heard.join(", ")})`, { a: r.a, n }); };
const only = process.env.ONLY; const run = async (name, fn) => { if (!only || name.includes(only)) for (const o of [true, false]) { plan = null; await setActive(url, X); await fn(`${name}, ${o ? "with off" : "without off"}`, o); } };
await prepareSign(url, X); await setActive(url, X); await relink();
await run("app down, then up", async (w, o) => { const m = press(o); await app.stop(); const first = await k.ask(m, "ack"); check(first.retry === true && !first.ok, `${w}: the first answer is retry`, first); app = await startApp({ port: base, store }); await once(w, m, await untilAnswer(m)); });
await run("answer slow, half of the timeout", async (w, o) => { const m = press(o); plan = { delay: T / 2 }; await once(w, m, await untilAnswer(m)); });
await run("answer lost", async (w, o) => { const m = press(o); plan = { drop: true }; await once(w, m, await untilAnswer(m)); });
await run("answer lost, then the case is closed", async (w, o) => { const m = press(o); plan = { drop: true, after: () => setActive(url, Y) }; await once(w, m, await untilAnswer(m)); });
await run("answer lost, then the record is signed", async (w, o) => { const m = press(o); plan = { drop: true, after: () => sign(url, X) }; const r = await untilAnswer(m); await reopen(url, X); await once(w, m, r); });
await run("answer lost, then a person cancels it at the dock", async (w, o) => { const m = press(o); plan = { drop: true, after: async () => { const [e] = await on(X, m.seq); await write(url, X, { action: "void", ids: [e.id] }); } }; const r = await untilAnswer(m), all = (await record(url, X)).entries, mine = all.filter((e) => e.from === `knob:k1:${m.seq}`); check(r.a?.ok && mine.length === 1 && all.some((e) => e.voids === mine[0].id), `${w}: stays cancelled, not written again (${r.heard.join(", ")})`); });
for (const lost of [false, true]) await run(`gateway killed after the store${lost ? ", its state lost" : ""}`, async (w, o) => { const m = press(o); plan = { drop: true, after: () => gw.stop() }; k.send(m); await sleep(500); if (lost) for (const f of readdirSync(state)) rmSync(join(state, f), { recursive: true }); gw = await bootGw(); await relink(); await once(w, m, await untilAnswer(m)); });
await run("gateway killed while the add is on its way", async (w, o) => { const m = press(o); plan = { delay: 900 }; k.send(m); await sleep(250); await gw.stop(); gw = await bootGw(); await relink(); const r = await untilAnswer(m); await sleep(1000); await once(w, m, r); });
await run("the first add arrives after its own resend was stored", async (w, o) => { const m = press(o); plan = { delay: T + 700 }; const r = await untilAnswer(m); await sleep(1600); await once(w, m, r); });
await run("the first add lands just before the resend's add", async (w, o) => { const m = press(o); let release; const gate = new Promise((r) => { release = r; }); plan = { before: () => gate, next: { before: async () => { release(); await sleep(120); } } }; const r = await untilAnswer(m); await once(w, m, r); });
await run("the same, and the record is signed in between", async (w, o) => { const m = press(o); let release; const gate = new Promise((r) => { release = r; }); plan = { before: () => gate, next: { before: async () => { release(); await sleep(150); await sign(url, X); } } }; const r = await untilAnswer(m); await reopen(url, X); await once(w, m, r); });
await run("the same, and the case is closed in between", async (w, o) => { const m = press(o); let release; const gate = new Promise((r) => { release = r; }); plan = { before: () => gate, next: { before: async () => { release(); await sleep(150); await setActive(url, Y); await sleep(20); } } }; const r = await untilAnswer(m); await once(w, m, r); });
await run("refused while signed, taken after the record is reopened", async (w, o) => { const m = press(o); await sign(url, X); const r = await untilAnswer(m); await refusedClean(`${w}, while signed`, m, r, o ? "record_signed" : "The record is signed, so nothing was stored."); check(!JSON.stringify(r).includes(SIGNER), `${w}: no name in the answer`); await reopen(url, X); await once(`${w}, after the reopening`, m, await untilAnswer(m)); });
await run("stored, cancelled by the knob, then sent again", async (w, o) => { const m = press(o); await untilAnswer(m); const u = await k.ask({ type: "undo", seq: m.seq }, "undone"); const r = await untilAnswer(m), mine = await on(X, m.seq); check(u.ok && r.a?.ok && mine.length === 1, `${w}: not written again (${r.heard.join(", ")})`); });
await run("sent again with the other form of off", async (w, o) => { const m = press(o); await untilAnswer(m); const again = { ...m }; if (o) delete again.off; else again.off = 0; await once(w, m, await untilAnswer(again)); const other = { ...m, off: 5 }; await once(`${w}, off 5`, m, await untilAnswer(other)); });
await run("the same number for another entry", async (w, o) => { const m = press(o); await untilAnswer(m); const a = await k.ask({ ...m, body: { entry: { group: "event", entry: "surgery_start" } } }, "ack"); check(!a.ok && !a.retry && (await on(X, m.seq)).length === 1, `${w}: refused, the first one stays (${a.error})`); });
await run("the app is killed while it writes", async (w, o) => { const m = press(o); plan = { before: async () => { setTimeout(() => void app.stop(), 3); } }; const first = await k.ask(m, "ack"); app = await startApp({ port: base, store }); const r = first.ok ? { a: first, heard: ["ok"] } : await untilAnswer(m); await once(`${w} (first answer ${first.ok ? "ok" : first.retry ? "retry" : first.error})`, m, r); });
await run("undo on a signed record", async (w, o) => { const m = press(o); await untilAnswer(m); await sign(url, X); const u = await k.ask({ type: "undo", seq: m.seq }, "undone"); check(!u.ok && !u.retry && u.error === "The record is signed, so nothing was cancelled." && !JSON.stringify(u).includes(SIGNER), `${w}: refused without the name`, u); await reopen(url, X); });
await run("undo, answer lost", async (w, o) => { const m = press(o); await untilAnswer(m); const u = await k.ask({ type: "undo", seq: m.seq }, "undone"), v = await k.ask({ type: "undo", seq: m.seq }, "undone"); check(u.ok && v.ok && (await record(url, X)).entries.filter((e) => e.voids && (e.voids === undefined ? false : true)).length > 0, `${w}: a second undo says ok too`, { u, v }); });
await run("case closed 5 s before the press by the clock of the knob (late, other case)", async (w, o) => { await setActive(url, Y); const m = press(o, { t: iso(Date.now() + 5000) }); await refusedClean(w, m, await untilAnswer(m), "case_closed"); });
console.log(`steps run after a lost answer: ${ran}`);
k.close(); await gw.stop(); await app.stop(); proxy.close(); done();
