// Third look, question 4: cursorOf() of the app against cursor.h of the knob, on the random runs that tools/host/nav-diff.mjs makes.
// usage: node --experimental-strip-types cursor-diff.mjs <nav.ts> <cursor.ts> <dir with menus.json and runs.jsonl> <output of cursor-diff>
import fs from "node:fs";
const N = await import(process.argv[2]), { cursorOf } = await import(process.argv[3]); const dir = process.argv[4];
const menus = JSON.parse(fs.readFileSync(`${dir}/menus.json`)), runs = fs.readFileSync(`${dir}/runs.jsonl`, "utf8").split("\n").filter(Boolean), got = fs.readFileSync(process.argv[5], "utf8").split("\n").filter(Boolean);
const states = {}, bad = {}, example = {}; let k = 0, total = 0;
const key = (c) => JSON.stringify([c.screen, c.section, c.path, c.item, c.value, c.unit, c.offsetMin]);
for (const line of runs) {
  const run = JSON.parse(line); let state = N.initial(menus[run.menu], { tzMin: 330, seq: run.seq, done: run.done });
  for (const { now, in: input } of run.steps) {
    if (input.type === "host") state = { ...state, mode: { kind: "result", result: "refused", line: input.line, clock: "", entrySeq: 0, until_ms: now + N.RESULT_MS } };
    else ({ state } = N.step(state, input.type === "menu" ? { type: "menu", menu: menus[input.menu] } : input, now));
    const [mode, json] = got[k++].split("\t"), c = JSON.parse(json).cursor, w = cursorOf(state); total++; states[mode] = (states[mode] ?? 0) + 1;
    if (key(c) !== key(w)) { bad[mode] = (bad[mode] ?? 0) + 1; example[mode] ??= `app ${key(w)}  knob ${key(c)}`; }
  }
}
console.log(`${total} states: ` + Object.entries(states).sort((a, b) => b[1] - a[1]).map(([m, n]) => `${m} ${n}`).join(", "));
console.log(Object.keys(bad).length ? Object.entries(bad).map(([m, n]) => `DIFFERENT in ${m}: ${n}, e.g. ${example[m]}`).join("\n") : "the same answer in every state");
