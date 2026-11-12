// Fills the given cache for one case and prints, per category, the sentences sent, passed and the resulting Wanderer inputs. No sentence text is printed.
// Run from the repo root: node scripts/warm-given.mjs <case dir>
// Env: JEV_API_KEY (never printed; without it nothing is sent and the rules' inputs are shown), ORBOX_NOTE_STORE_DIR (the cache goes to <it>/given-cache; default a temporary folder).
import { createJiti } from "jiti"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { basename, dirname, resolve } from "node:path";
const W = process.cwd();
const jiti = createJiti(import.meta.url, { alias: { "@": W + "/src", "server-only": W + "/scripts/empty.cjs" } });
const dir = resolve(process.argv[2] ?? "");
if (!process.argv[2]) { console.error("usage: node scripts/warm-given.mjs <case dir>"); process.exit(2); }
process.env.ORBOX_PRIVATE_CASES_DIR = dirname(dir);
if (!process.env.ORBOX_NOTE_STORE_DIR) process.env.ORBOX_NOTE_STORE_DIR = mkdtempSync(tmpdir() + "/given-store-");
const { readCase } = await jiti.import(W + "/src/lib/read-case.ts");
const { givenForCase } = await jiti.import(W + "/src/lib/given/case.ts");
const { givenUse, jevConfigured } = await jiti.import(W + "/src/lib/given/jev.ts");
const { wandererFor } = await jiti.import(W + "/src/lib/wanderer.ts");
const id = basename(dir);
const pack = await readCase(id);
const show = (w) => (w ? `${w.percent}; ` + w.inputs.filter((i) => ["norepinephrine", "epinephrine", "vasopressin", "eryUnits", "labs"].includes(i.key)).map((i) => `${i.key}=${i.held ? i.text : "none"}`).join(", ") : "no score");
console.log("rules  :", show(wandererFor(pack, { cvp: true })));
if (!jevConfigured()) { console.log("JEV_API_KEY is not set in this shell: nothing sent. Run again where the unit's client has its key."); process.exit(0); }
for (const pass of ["cold", "warm"]) {
  const before = givenUse.calls; const t = Date.now();
  const r = await givenForCase(pack, id);
  console.log(`${pass}: ${Date.now() - t} ms, Jev calls ${givenUse.calls - before}, from cache ${r.cached}, timed out ${r.timedOut}`);
  for (const [cat, s] of Object.entries(r.stats)) console.log(`  ${cat}: candidates ${s.candidates}, sent ${s.sent}, passed ${s.passed}`);
  if (pass === "warm") console.log("jev    :", show(wandererFor({ ...pack, given: r.map }, { cvp: true })));
}
