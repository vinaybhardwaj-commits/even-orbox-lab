// One property of the rule: a press of just now (at most 3 s ago by the clock of the server) for the case that is on the table is always taken, whatever the history holds. Lines may be missing, unreadable, or have any time.
// Run: node .bc/review/no-lockout.mjs [tries]   (RULE_TS: another late-rule.ts)
import { createRequire } from "node:module"; import { join } from "node:path"; import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, ""); const { createJiti } = createRequire(join(REPO, "package.json"))("jiti");
const R = await createJiti(import.meta.url).import(process.env.RULE_TS ?? `${REPO}/src/lib/knob/late-rule.ts`);
const N = Number(process.argv[2] ?? 2000000), now = 1.8e12, pick = (l) => l[Math.floor(Math.random() * l.length)], int = (a, b) => a + Math.floor(Math.random() * (b - a + 1)); let refused = 0, tidy = 0; const shapes = {}, shortest = {};
for (let n = 0; n < N; n++) {
  const steps = [], chained = Math.random() < 0.7; let last = null, at = now - int(0, 6) * 3600000;
  for (let k = int(0, 7); k > 0; k--) { at += pick([int(0, 20000), int(0, 3600000), -int(0, 7200000)]); const next = pick(["X", "Y", "Z", null]); if (Math.random() < 0.06) steps.push(null); else steps.push({ ot: "OT3", old: chained ? last : pick(["X", "Y", null]), new: next, at }); last = next; }
  if (R.wasActive(steps, "X", true, now - int(0, 3000), now - 0, now)) continue; refused++;
  const s = steps.map((x) => (x ? `${x.old}>${x.new}${x.at > now ? " (later than now)" : ""}` : "unreadable")).join(", "); if (chained && !steps.includes(null) && steps.at(-1)?.new === "X") { tidy++; shortest[steps.length] ??= s; } shapes[steps.length] = (shapes[steps.length] ?? 0) + 1;
}
console.log(`${N} histories: ${refused} times a press of just now for the case on the table was refused (${tidy} with an unbroken, readable history that ends with its opening line)`); for (const k of Object.keys(shortest).slice(0, 3)) console.log(`  ${k} lines: ${shortest[k]}`);
process.exit(refused ? 1 : 0);
