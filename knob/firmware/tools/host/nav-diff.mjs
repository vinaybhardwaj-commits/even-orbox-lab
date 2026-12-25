// The TypeScript side of nav-diff.sh: makes random runs with ref/nav.ts, then compares what knob/nav.h made of the same inputs.
// usage: node nav-diff.mjs make <dir> <seed> <runs> <steps> ; node nav-diff.mjs compare <dir>
import fs from "node:fs";
import * as N from "../../ref/nav.ts";

const [what, dir, seedArg, runsArg, stepsArg] = process.argv.slice(2);
const golden = JSON.parse(fs.readFileSync(new URL("../../ref/golden.json", import.meta.url)));

/** The screen, rows, mode and effect in one shape for both sides. */
const modeOf = (m) => {
  switch (m.kind) {
    case "home": case "last": return { kind: m.kind, i: m.i };
    case "list": return { kind: m.kind, i: m.i, path: m.path };
    case "confirm": return { kind: m.kind, path: m.path, id: m.id, option: m.option, offsetMin: m.offsetMin, gone: !!m.gone };
    case "offset": return { kind: m.kind, i: m.i, line: m.pending.line, ...(m.src ? { srcPath: m.src.path, srcId: m.src.id } : {}), back: modeOf(m.back) };
    case "result": return { kind: m.kind, result: { saved: 0, queued: 1, refused: 2 }[m.result], line: m.line, clock: m.clock, entrySeq: m.entrySeq, until: m.until_ms, arm: m.arm ?? 0, calm: !!m.calm };
    case "cancel": return { kind: m.kind, seq: m.seq };
    case "held": return { kind: m.kind, seq: m.seq, arm: m.arm ?? 0, ...(m.since !== undefined ? { since: m.since } : {}) };
    case "notice": return { kind: m.kind, text: m.text, until: m.until_ms, ...(m.body !== undefined ? { body: m.body } : {}), i: m.i ?? -1, calm: !!m.calm };
  }
};
const STATUS = { queued: 0, saved: 1, held: 3 };
const RING = { green: 1, amber: 2, red: 3 };
const snapshot = (state, effect) => {
  const s = N.screen(state);
  return {
    mode: modeOf(state.mode),
    done: state.done.map((d) => [d.seq, d.caseId, d.line, d.clock, STATUS[d.status], d.undone, d.error ?? "", d.label ?? "", d.stands ?? null, !!d.told]),
    sec: state.sec, hand: state.hand ?? null, noCase: !!state.noCase, seq: state.seq, case: state.menu.caseId,
    ...(effect ? { effect: effect.store ? { store: { caseId: effect.store.caseId, body: effect.store.body, off: effect.store.t_offset_min, seq: effect.store.seq, line: effect.store.line } } : effect } : {}),
    screen: {
      header: s.header, title: s.title, hint: s.hint, selected: s.selected, ring: s.ring ? RING[s.ring] : 0,
      ...(s.value !== undefined ? { value: s.value } : {}),
      items: s.items.map((i) => [i.index, i.text, i.selected, !!i.held]),
      buttons: s.buttons.map((b) => [b.id, b.label]),
      sections: (s.sections ?? []).map((x) => [x.index, x.label, x.icon, x.selected, ...(x.total !== undefined ? [x.total] : [])]),
    },
  };
};

const clone = (x) => JSON.parse(JSON.stringify(x));
const menus = (() => {
  const g = golden.menus.general, r = golden.menus.regional;
  const real = (m, caseId, label, extra = {}) => ({ ...clone(m), demo: false, caseId, case: { ...m.case, label }, ...extra });
  const fewer = real(g, "c1", "OT 3 fixture");   // the same case with items gone: a Confirm or list item that vanishes
  for (const sec of fewer.home) if (sec.children.length > 2 && !sec.direct && !sec.children.some((c) => c.kind === "last")) sec.children = sec.children.filter((_, k) => k % 3 !== 1);
  const noSections = real(g, "c1", "OT 3 fixture");
  noSections.home = noSections.home.filter((s) => s.id !== "events" && s.id !== "blood");
  return [real(g, "c1", "OT 3 fixture"), real(r, "c2", "OT 4, a second case"), real(g, "c1", "OT 3 fixture", { signed: true }), fewer, noSections, clone(g)];
})();

const ERRORS = ["", "case_closed", "record_signed", "That is not an entry.", "a\nb", "\r\n\t", "line one\nCase: another\tpatient", "x\u007f\u007fy\n", "héllo — · ok", "The entry was not accepted because the record was closed and archived before it arrived. ".repeat(3), undefined];

if (what === "make") {
  let a = Number(seedArg) >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n) => Math.floor(rnd() * n);
  const pick = (v) => v[int(v.length)];
  const chance = (p) => rnd() < p;
  fs.writeFileSync(`${dir}/menus.json`, JSON.stringify(menus));
  const runs = [], want = [], seen = {};
  const count = (k) => { seen[k] = (seen[k] ?? 0) + 1; };
  for (let r = 0; r < Number(runsArg); r++) {
    const done = [];
    const n = chance(0.45) ? 0 : chance(0.02) ? 75 + int(10) : 1 + int(9);
    for (let k = n; k >= 1; k--) {
      const status = n > 20 && !chance(0.05) ? "saved" : pick(["queued", "saved", "saved", "held"]);
      const d = { seq: k, caseId: pick(["c1", "c1", "c2", "demo:fixture"]), line: `line ${k}`, clock: "15:30", status, undone: chance(n > 20 ? 0.03 : 0.15) };
      if (status === "held" && chance(0.8)) d.error = pick(ERRORS) ?? "";
      if (chance(0.6)) d.label = "OT old case";
      if (status !== "held" && chance(n > 20 ? 0.03 : 0.25)) d.stands = N.reasonOf(pick(ERRORS));
      if (chance(0.4)) d.told = true;
      done.push(d);
    }
    const menu = chance(0.1) ? int(menus.length) : 0;
    let state = N.initial(menus[menu], { tzMin: 330, seq: n, done: clone(done) });
    let now = 1798200000000 + int(100000);
    const steps = [], out = [], queue = [];
    while (steps.length < Number(stepsArg)) {
      now += pick([0, 1, 100, 300, 700, 999, 1000, 1001, 1500, 1999, 2001, 2999, 3000, 3001, 9999, 10000, 10001, 250, 250, 500, 500]);
      if (chance(0.012)) now += pick([59999, 60000, 60001, 90000, 600000]);        // minutes without a hand
      if (chance(0.006)) now -= pick([500, 1000, 5000, 60000, 3600000]);           // the clock is put back
      // Aimed at the edges of a message: 1 s after it came up, and for a hold 2 s; and at QUIET_MS and IDLE_MS after the last hand.
      const md = state.mode;
      const up = md.kind === "notice" ? md.until_ms - (md.body === undefined ? N.NOTICE_MS : N.RESULT_MS) : md.kind === "result" && md.result === "refused" ? md.until_ms - N.RESULT_MS : md.kind === "held" ? md.since : undefined;
      if (up !== undefined && chance(0.3)) now = up + pick([-1, 0, 500, 999, 1000, 1001, 1999, 2000, 2001, 9999, 10000, 10001]);
      else if (state.hand !== undefined && chance(0.05)) now = state.hand + pick([1499, 1500, 1501, 59999, 60000, 60001]);
      if (!queue.length && chance(0.02)) for (let q = int(5) + 2; q > 0; q--) queue.push({ type: "tick" });   // nobody there
      const screen = N.screen(state);
      let input = queue.shift();
      if (!input && state.mode.kind === "result" && state.mode.result === "refused" && chance(0.15)) input = { type: pick(["hold", "hold", "touchHold", "press"]) };
      if (!input) {
        const k = rnd();
        const someSeq = () => (state.done.length && !chance(0.05) ? pick(state.done).seq : int(80));
        const lookSeq = () => (state.mode.kind === "result" && chance(0.6) ? state.mode.entrySeq : (state.mode.kind === "held" || state.mode.kind === "cancel") && chance(0.6) ? state.mode.seq : someSeq());
        if (k < 0.04) { queue.push({ type: "tap", index: int(12) }, { type: "button", id: "save" }); input = { type: "tap", index: 0 }; }                 // towards a store
        else if (k < 0.09) { queue.push({ type: "tap", index: 2 }); input = { type: "tap", index: 1 }; }                                                    // towards Last
        else if (k < 0.19) input = { type: "turn", dir: pick([1, -1]) };
        else if (k < 0.31) input = { type: "press" };
        else if (k < 0.35) input = { type: "hold" };
        else if (k < 0.37) input = { type: "touchHold" };
        else if (k < 0.45) input = { type: "tap", index: screen.items.length && chance(0.8) ? pick(screen.items).index : int(20) - 2 };
        else if (k < 0.49) input = { type: "swipe", dir: pick(["left", "right", "up", "down"]) };
        else if (k < 0.57) input = { type: "button", id: screen.buttons.length && chance(0.85) ? pick(screen.buttons).id : pick(["save", "back", "cancel", "undo", "keep", "step:50"]) };
        else if (k < 0.66) input = { type: "tick" };
        else if (k < 0.76) { const ok = chance(0.4); input = { type: "ack", seq: lookSeq(), ok, ...(ok ? {} : { error: pick(ERRORS) }) }; }
        else if (k < 0.85) { const ok = chance(0.35); const undone = state.done.filter((d) => d.undone); input = { type: "undo_ack", seq: undone.length && chance(0.8) ? pick(undone).seq : someSeq(), ok, ...(ok ? {} : { error: pick(ERRORS) }) }; }
        else if (k < 0.91) input = { type: "menu", menu: chance(0.4) ? 0 : int(menus.length) };
        else if (k < 0.93) input = { type: "no_case" };
        else if (k < 0.935) input = { type: "host", line: "No link yet. Nothing was stored." };
        else { input = { type: "tick" }; if (state.mode.kind !== "home") queue.push({ type: "swipe", dir: "right" }, { type: "swipe", dir: "right" }, { type: "tick" }); }
      }
      // A case change, or an answer, while a message is up.
      if (!queue.length && (state.mode.kind === "notice" || state.mode.kind === "result") && chance(0.06)) queue.push(chance(0.3) ? { type: "no_case" } : { type: "menu", menu: int(menus.length) }, { type: "tick" });
      input = clone(input);   // an undefined error is left out, as on the wire
      let effect;
      const before = state.mode;
      if (input.type === "host") state = { ...state, mode: { kind: "result", result: "refused", line: input.line, clock: "", entrySeq: 0, until_ms: now + N.RESULT_MS } };
      else ({ state, effect } = N.step(state, input.type === "menu" ? { type: "menu", menu: menus[input.menu] } : input, now));
      steps.push({ now, in: input });
      out.push(snapshot(state, effect));
      count(state.mode.kind);
      if (state.mode.calm && !before.calm) count("turned calm");
      if (state.mode === before && !["tick", "ack", "undo_ack", "menu", "no_case", "host"].includes(input.type) && (before.kind === "notice" || (before.kind === "result" && before.result === "refused") || before.since !== undefined)) count("ignored on a message");
      if (input.type === "tick" && before.kind !== "home" && before.kind !== "notice" && before.kind !== "result" && state.mode.kind === "home") count("left alone");
      if ((input.type === "ack" || input.type === "undo_ack" || input.type === "menu" || input.type === "no_case") && before.kind === "notice" && before.i !== undefined && state.mode.kind === "home") count("out of date");
      if (state.mode.kind === "held" && before.kind === "result") count("hold on refused");
      if (state.mode.kind === "notice" && state.mode.body?.includes("\nCase: ") && state.mode.text === "Not sent") count("names another case");
      if (effect) count(`effect ${Object.keys(effect)[0]}`);
      if (state.mode.kind === "notice" && state.mode.body !== undefined) count(`body: ${state.mode.text.replace(/^\d+/, "n")}`);
    }
    runs.push(JSON.stringify({ done, seq: n, menu, steps }));
    want.push(JSON.stringify(out));
  }
  fs.writeFileSync(`${dir}/runs.jsonl`, runs.join("\n") + "\n");
  fs.writeFileSync(`${dir}/want.jsonl`, want.join("\n") + "\n");
  console.log("reached:", Object.entries(seen).map(([k, v]) => `${k} ${v}`).join(", "));
} else {
  const canon = (x) => (Array.isArray(x) ? x.map(canon) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x);
  const lines = (f) => fs.readFileSync(`${dir}/${f}`, "utf8").split("\n").filter(Boolean);
  const runs = lines("runs.jsonl"), want = lines("want.jsonl"), got = lines("got.jsonl");
  let at = 0, bad = 0, total = 0;
  for (let r = 0; r < want.length; r++) {
    const w = JSON.parse(want[r]);
    let differs = false;
    for (let k = 0; k < w.length; k++, at++, total++) {
      if (differs) continue;
      const g = got[at] ? JSON.parse(got[at]) : {};
      if (JSON.stringify(canon(w[k])) === JSON.stringify(canon(g))) continue;
      differs = true; bad++;
      if (bad > 3) continue;
      console.log(`run ${r} step ${k} input ${JSON.stringify(JSON.parse(runs[r]).steps[k].in)}`);
      for (const key of new Set([...Object.keys(w[k]), ...Object.keys(g)])) {
        const x = JSON.stringify(canon(w[k][key])), y = JSON.stringify(canon(g[key]));
        if (x !== y) console.log(`  ${key}\n    ts  ${x}\n    c++ ${y}`);
      }
    }
  }
  if (got.length !== total) { console.log(`the C++ side wrote ${got.length} steps of ${total}`); bad++; }
  console.log(`nav-diff: ${want.length} runs, ${total} steps, ${bad} runs differ`);
  process.exit(bad ? 1 : 0);
}
