// The word `late` when the app and the gateway are not of the same age (a release or a way back in any order): the knob sends refused entries again only when the frame says it.
// Run: node .bc/review/late-word.mjs
import { EV, Knob, NEW_APP, NEW_GW, OLD_APP, OLD_GW, X, Y, check, done, iso, record, setActive, sleep, startApp, startGw, tmp } from "./harness.mjs";
let port = 47800; for (const [a, dirA] of [["new", NEW_APP], ["old", OLD_APP]]) for (const [g, dirG] of [["new", NEW_GW], ["old", OLD_GW]]) {
  const app = await startApp({ dir: dirA, port: port++, store: tmp("late") }); await setActive(app.url, X); const gw = await startGw({ dir: dirG, port: port++, appUrl: app.url }); const k = await Knob.link(port - 1);
  const push = await k.next((f) => f.type === "menu", 9000); k.send({ type: "menu" }); const ans = await k.next((f) => f.type === "menu", 9000); const want = a === "new" && g === "new";
  check((push.late === true) === want && (ans.late === true) === want, `${a} app, ${g} gateway: late on the frame ${push.late} / ${ans.late}, inside the menu ${push.menu.late}, now ${push.now ? "in the push" : "-"} / ${ans.now ? "in the answer" : "-"}`);
  // an entry of the new knob (with off) and of the older one (without), for the case on the table and for the case that has just closed
  const send = async (seq, caseId, off, ago) => { const p = Date.now() - ago; const a = await k.ask({ type: "entry", seq, caseId, t: iso(p - (off ?? 0) * 60000), body: { entry: EV }, ...(off === undefined ? {} : { off }) }, "ack"); const n = (await record(app.url, caseId)).entries.filter((e) => e.from === `knob:k1:${seq}`).length; return a.ok && n === 1 ? "stored" : !a.ok && n === 0 ? `${a.retry ? "retry" : a.error}` : `WRONG ${JSON.stringify(a)} ${n}`; };
  const now = [await send(1, X, 0, 0), await send(2, X, 10, 0), await send(3, X, undefined, 0)]; check(now.every((x) => x === "stored"), `${a} app, ${g} gateway: entries for the case on the table, new knob now, new knob 10 min ago, older knob: ${now.join(", ")}`);
  const at = Date.now(); await sleep(50); await setActive(app.url, Y); const late = await send(4, X, 0, Date.now() - at), older = await send(5, X, undefined, Date.now() - at); check(late === (a === "new" && g === "new" ? "stored" : "case_closed") && older === "case_closed", `${a} app, ${g} gateway: pressed just before the switch, sent after it: new knob ${late}, older knob ${older}`);
  k.close(); await gw.stop(); await app.stop();
}
done();
