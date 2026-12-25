// The way of spec 3.4, F14, on the BUILT app and gateway: the answer to the knob's own `menu` request carries `now`, and the knob moves its clock only when it is more than 1 s outside the range [now - uptime at the answer, now - uptime at the request].
// The server's clock is moved while the knob is linked (clock-preload.cjs), then a case starts. Also: a slow answer, a push in between, and a slow drift on a link that stays up.
// Run: node .bc/review/clock-menu.mjs
import { writeFileSync } from "node:fs"; import { join } from "node:path"; import { fileURLToPath } from "node:url";
import { EV, Knob, X, Y, check, done, iso, record, setActive, sleep, startApp, startGw, tmp } from "./harness.mjs"; import { startProxy } from "./proxy.mjs";
const base = 47840, preload = fileURLToPath(new URL("./clock-preload.cjs", import.meta.url)), store = tmp("cm"), clockFile = join(store, "CLOCK"), env = { RV_CLOCK: clockFile }, set = async (ms) => { writeFileSync(clockFile, String(ms)); await sleep(150); };
await (async () => writeFileSync(clockFile, "0"))(); let slow = 0;
const app = await startApp({ port: base, store, preload, env }), proxy = await startProxy(base + 1, base, { onRequest: async (t, c) => { c.slow = slow && t.includes("/knob-menu"); }, onAnswer: async (_, c) => { if (c.slow) { c.slow = false; await sleep(slow); } } }), gw = await startGw({ port: base + 2, appUrl: `http://127.0.0.1:${base + 1}`, preload, env });
let shift = 0, seq = 0; const up = () => performance.now(); const server = () => Date.now() + shift;
const k = await Knob.link(base + 2); let offset = server() - up(); /* set at the welcome */ const moves = [];
/** One `menu` request as the firmware makes it: only the answer that carries `now` counts. Returns how far the clock was moved. */
async function ask() { const askedAt = up(); k.frames.length = 0; k.send({ type: "menu" }); const f = await k.next((x) => (x.type === "menu" || x.type === "no_case") && x.now !== undefined, 20000); const low = Date.parse(f.now) - up(), high = Date.parse(f.now) - askedAt; const was = offset; if (offset < low - 1000) offset = low; else if (offset > high + 1000) offset = high; moves.push(Math.round(offset - was)); return Math.round(offset - was); }
const off = () => Math.round(offset + up() - server());
async function press(c) { const at = offset + up(), n = ++seq; const a = await k.ask({ type: "entry", seq: n, caseId: c, t: iso(at), off: 0, body: { entry: EV } }, "ack"); const e = (await record(app.url, c)).entries.find((x) => x.from === `knob:k1:${n}`); return `${a.ok ? "stored" : a.error}${e ? ` (${Math.abs(Date.parse(e.t) - server()) < 1500 ? "right time" : `${Math.round((Date.parse(e.t) - server()) / 60000)} min off`})` : ""}`; }
try {
  for (const [name, by] of [["put forward 30 min", 30 * 60000], ["put back 30 min", -30 * 60000], ["put forward 8 s", 8000]]) {
    await setActive(app.url, null); await sleep(5200); shift += by; await set(shift); await setActive(app.url, X);
    const first = await press(X); console.log(`note ${name}: a press for the new case before the next menu request: ${first}`);
    const moved = await ask(); check(Math.abs(moved - by) < 1500, `${name}: the next answer to menu moves the clock by ${moved} ms`); check(Math.abs(off()) < 1100, `${name}: then the clock is ${off()} ms off`); const then = await press(X); check(then === "stored (right time)", `${name}: a press after it: ${then}`);
  }
  slow = 6000; const moved = await ask(); check(moved === 0, `an answer that takes 6 s does not move a right clock (${moved} ms)`); slow = 0;
  offset += 900; check((await ask()) === 0, "a clock 0.9 s off stays"); offset += 1500; check(Math.abs((await ask()) + 2400) < 300, `a clock 2.4 s ahead is set right (${moves.at(-1)} ms)`); offset -= 2500; check(Math.abs((await ask()) - 2500) < 300, `a clock 2.5 s behind is set right (${moves.at(-1)} ms)`);
  // a push must not carry the time, also when a request is open
  k.frames.length = 0; await setActive(app.url, Y); const push = await k.next((f) => f.type === "menu", 9000); check(push.now === undefined && push.late === true && push.menu.caseId === Y, "a push has no `now`, and says `late`"); await setActive(app.url, null); const none = await k.next((f) => f.type === "no_case", 9000); check(none.now === undefined && none.late === undefined, "a pushed no_case has neither"); k.send({ type: "menu" }); const ans = await k.next((f) => f.type === "no_case", 9000); check(ans.now !== undefined, "an answer no_case carries the time");
  // the app is away: an error, no time, and the clock stays
  await app.stop(); k.frames.length = 0; k.send({ type: "menu" }); const err = await k.next((f) => f.type === "error" || f.type === "menu" || f.type === "no_case", 20000); check(err.type === "error" && err.now === undefined, `the app is away: ${err.type}, no time`);
} finally { k.close(); await gw.stop(); await app.stop().catch(() => undefined); proxy.close(); }
done();
