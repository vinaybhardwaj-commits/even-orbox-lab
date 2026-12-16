// Expected side of the Offset differential: runs ref/nav.ts (node 24 strips the types) on the golden general menu through every Offset store scenario
// and prints one line per scenario: name TAB t_offset_min TAB line TAB body-json. tools/host/offset-dump (C++, nav.h) prints the same; offset-check.sh compares them.
import fs from "node:fs";
import * as N from "../../ref/nav.ts";
const g = JSON.parse(fs.readFileSync(new URL("../../ref/golden.json", import.meta.url)));
const menu = g.menus.general;
const NOW = Date.parse("2026-11-25T10:00:00Z");
const T = (n, w) => Array(n).fill(w);
const scen = [];
for (let a = 0; a < 4; a++) for (let j = 0; j < 4; j++) for (const fin of ["press", "button:save"]) scen.push([`drugs a${a} off${j} ${fin}`, ["press", ...T(a, "turn+"), "press", "hold", ...T(j, "turn+"), fin]]);
for (let k = 1; k <= 5; k++) for (let j = 0; j < 4; j++) for (const o of ["hold", "touchhold"]) for (const fin of ["press", "button:save"]) scen.push([`events k${k} ${o} off${j} ${fin}`, ["tap:8", `tap:${k}`, o, ...T(j, "turn+"), fin]]);
for (let j = 0; j < 4; j++) for (const fin of ["press", "button:save"]) scen.push([`urine total off${j} ${fin}`, ["tap:6", "hold", ...T(j, "turn+"), fin]]);
fs.writeFileSync(new URL("./offset-scen.txt", import.meta.url), scen.map(([n, w]) => `${n}\t${w.join(" ")}`).join("\n") + "\n");
const input = (w) => w === "press" || w === "hold" ? { type: w } : w === "touchhold" ? { type: "touchHold" } : w.startsWith("turn") ? { type: "turn", dir: w === "turn+" ? 1 : -1 } : w.startsWith("tap:") ? { type: "tap", index: +w.slice(4) } : w.startsWith("button:") ? { type: "button", id: w.slice(7) } : { type: "tick" };
for (const [name, words] of scen) {
  let st = N.initial(menu, { tzMin: 330 }); let eff = null;
  for (const w of words) { const r = N.step(st, input(w), NOW); st = r.state; if (r.effect && r.effect.store) eff = r.effect.store; }
  console.log(eff ? `${name}\t${eff.t_offset_min}\t${eff.line}\t${JSON.stringify(eff.body)}` : `${name}\tnone`);
}
