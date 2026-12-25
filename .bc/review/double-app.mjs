// double-app.mjs: equal knob adds at the same moment at the app (OLD=1 for the old build)
import { NEW_APP, OLD_APP, X, add, addBody, record, setActive, startApp, tmp, sleep } from "./harness.mjs";
const old = !!process.env.OLD;
const app = await startApp({ dir: old ? OLD_APP : NEW_APP, port: old ? 47122 : 47121, store: tmp("dbl") });
try {
  await setActive(app.url, X); await sleep(50);
  for (const [n, gapMs] of [[2, 0], [2, 1], [2, 2], [2, 4], [5, 0]]) {
    let doubled = 0, worst = 1, lost = 0; const answers = {};
    for (let k = 0; k < 60; k++) {
      const seq = 1000 * n + 100 * gapMs + k + 1 + (n === 5 ? 50000 : 0), body = addBody(X, seq, { made: Date.now() });
      const rs = await Promise.all(Array.from({ length: n }, async (_, i) => { if (i && gapMs) await sleep(gapMs * i); return add(app.url, body); }));
      for (const r of rs) { const a = `${r.status} ${r.error ?? "ok"}`; answers[a] = (answers[a] ?? 0) + 1; }
      const twins = (await record(app.url, X)).entries.filter((e) => e.from === `knob:k1:${seq}`).length;
      if (twins > 1) doubled++; if (twins === 0) lost++; worst = Math.max(worst, twins);
    }
    console.log(`${old ? "OLD" : "NEW"} ${n} equal adds, ${gapMs} ms apart: ${doubled} of 60 written more than once (worst ${worst} copies), ${lost} lost; answers ${JSON.stringify(answers)}`);
  }
} finally { await app.stop(); }
process.exit(0);
