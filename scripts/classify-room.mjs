#!/usr/bin/env node
// Classifies the room speech of a case with the room classifier (src/lib/note-agent/room-class.ts) and keeps the verdicts in the case's file:
// derived/room-classes.json of a private case, room-classes-<caseId>.json under ORBOX_NOTE_STORE_DIR of the server for a public one.
// Run against a running server: node scripts/classify-room.mjs <caseId|--all> [--base http://127.0.0.1:43144] [--out <dir>]
// Prints, per case, the count of lines by class and the room proposals before (relevance rules) and after (classifier); the lines whose class changed are written to <out>/room-<case>.json
// (kept out of the output: they hold the words of the room). Exit code 1 when a case could not be classified.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : fallback; };
const base = flag("--base", process.env.BASE ?? "http://127.0.0.1:43144").replace(/\/+$/, "");
const out = flag("--out", join(process.cwd(), ".bc/scratch/room"));
const positional = args.filter((arg, at) => !arg.startsWith("--") && !(args[at - 1] ?? "").startsWith("--base") && !(args[at - 1] ?? "").startsWith("--out"));
const target = args.includes("--all") ? "--all" : positional[0];
const ALL = ["sim-lap-chole", "track-a", "x7TDbyB4H9FOgRwUZDWl", "ot3-20261111-case1", "open-maxfac-hyled", "ot3-20261111-case2"];
if (!target) { console.error("usage: classify-room.mjs <caseId|--all> [--base URL] [--out DIR]"); process.exit(2); }
mkdirSync(out, { recursive: true });

const cases = target === "--all" ? ALL : [target];
let failed = 0;
console.log("case                     lines heard  fact question order plan chat none | proposals before -> after | changed");
for (const id of cases) {
  const response = await fetch(`${base}/api/note-agent/room-classes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: id }) });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) { console.log(`${id.padEnd(24)} FAILED ${response.status} ${data?.error ?? ""}`); failed += 1; continue; }
  const c = data.byClass;
  const unclassified = c.none;
  writeFileSync(join(out, `room-${id}.json`), JSON.stringify(data, null, 1));
  console.log(`${id.padEnd(24)} ${String(data.lines).padStart(5)} ${String(data.heard).padStart(5)} ${String(c.fact).padStart(5)} ${String(c.question).padStart(8)} ${String(c.order).padStart(5)} ${String(c.plan).padStart(4)} ${String(c.chat).padStart(4)} ${String(c.none).padStart(4)} | ${String(data.proposals.before).padStart(6)} -> ${String(data.proposals.after).padEnd(6)} | ${data.changed.length}  file ${data.file ?? "memory"}`);
  if (unclassified) { console.log(`  ${unclassified} line(s) have no verdict (model down or answer unreadable)`); failed += 1; }
}
process.exit(failed ? 1 : 0);
