// Bench of the given classifier over a TSV of labelled sentences.
// Run from the repo root: node scripts/bench-given.mjs <rows.tsv> [--live]
// TSV columns (header row): id src cat label expected_count P_yes count_choice count_p latency_ms sentence [rule_yes rule_count]
// Without --live the Jev scores are read from the P_yes / count_choice / count_p columns (no network). With --live every candidate is sent to Jev
// through the server client (JEV_API_KEY from the environment, never printed). Prints wrong-yes and miss counts per category and policy.
import { createJiti } from "jiti"; import { readFileSync } from "node:fs";
const W = process.cwd();
const jiti = createJiti(import.meta.url, { alias: { "@": W + "/src", "server-only": W + "/scripts/empty.cjs" } });
const { ruleVerdict, isCandidate } = await jiti.import(W + "/src/lib/given/rules.ts");
const { classify } = await jiti.import(W + "/src/lib/given/classify.ts");
const jev = await jiti.import(W + "/src/lib/given/jev.ts");
const { givenConfig } = await jiti.import(W + "/src/lib/given/config.ts");
const live = process.argv.includes("--live");
const file = process.argv.slice(2).find((a) => !a.startsWith("--"));
const [head, ...lines] = readFileSync(file, "utf8").split("\n").filter(Boolean);
const cols = head.split("\t");
const rows = lines.map((l) => Object.fromEntries(l.split("\t").map((v, i) => [cols[i], v])));
if (!live) {
  const by = new Map(rows.map((r) => [`${r.cat}\u0000${r.sentence}`, r]));
  jev.setJevTransport(async (sentence, category) => {
    const r = by.get(`${category}\u0000${sentence}`);
    if (!r || r.P_yes === "") throw new Error("no score");
    return { p: Number(r.P_yes), ...(r.count_choice ? { count: { choice: r.count_choice, p: Number(r.count_p) } } : {}) };
  });
}
const POLICIES = {
  rules: (row) => ruleVerdict(row.sentence, row.cat).yes,
  [`jev>=${givenConfig.high()}`]: (row) => row.p !== null && row.p >= givenConfig.high(),
  [`policy(${givenConfig.high()}|rules&${givenConfig.rule()})`]: (row) => row.classified,
};
const table = {};
let calls = 0;
const t0 = Date.now();
for (const r of rows) {
  const row = { ...r, p: r.P_yes === "" ? null : Number(r.P_yes) };
  if (live) { row.classified = (await classify(row.sentence, row.cat)).given; calls += isCandidate(row.sentence, row.cat) ? 1 : 0; }
  else row.classified = (await classify(row.sentence, row.cat)).given;
  const label = row.label === "1";
  // A sentence with no category word is never sent; it is not given under any Jev policy.
  for (const [name, fn] of Object.entries(POLICIES)) {
    const said = fn(row);
    const cell = ((table[row.cat] ??= {})[name] ??= { wrongYes: 0, miss: 0, neg: 0, pos: 0 });
    if (label) { cell.pos += 1; if (!said) cell.miss += 1; } else { cell.neg += 1; if (said) cell.wrongYes += 1; }
  }
}
console.log(`rows ${rows.length}${live ? `, live Jev calls ${calls}, ${Date.now() - t0} ms` : ", scores from the file"}`);
for (const cat of Object.keys(table)) for (const [name, c] of Object.entries(table[cat])) console.log(`${cat}\t${name}\twrong-yes ${c.wrongYes}/${c.neg}\tmiss ${c.miss}/${c.pos}`);
const total = {};
for (const cat of Object.keys(table)) for (const [name, c] of Object.entries(table[cat])) { const t = (total[name] ??= { w: 0, m: 0 }); t.w += c.wrongYes; t.m += c.miss; }
for (const [name, t] of Object.entries(total)) console.log(`ALL\t${name}\twrong-yes ${t.w}\tmiss ${t.m}`);
