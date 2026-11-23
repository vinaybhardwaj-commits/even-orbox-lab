#!/usr/bin/env node
// Classifies the room speech of a case with the room classifier (src/lib/note-agent/room-class.ts) and keeps the verdicts in the case's file:
// derived/room-classes.json of a private case, room-classes-<caseId>.json under ORBOX_NOTE_STORE_DIR for a public one. No server and no HTTP route: the module is imported here (jiti, as the other scripts do).
// Env (the pool, as the server has it): LLM_POOL_URL, LLM_POOL_TOKEN_FILE; ORBOX_PRIVATE_CASES_DIR; ORBOX_NOTE_STORE_DIR for the public cases.
// Run: node scripts/classify-room.mjs <caseId|--all> [--out <dir>] [--force]
// Refuses to run without a case id or --all. Prints, per case, the count of lines by class and the room proposals before (relevance rules) and after (classifier); the lines whose class changed
// are written to <out>/room-<case>.json (kept out of the output: they hold the words of the room). Exit code 1 when a case could not be classified.
import { createJiti } from "jiti";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : fallback; };
const root = process.cwd();
const out = flag("--out", join(root, ".bc/scratch/room"));
const positional = args.filter((arg, at) => !arg.startsWith("--") && args[at - 1] !== "--out");
const target = args.includes("--all") ? "--all" : positional[0];
const ALL = ["sim-lap-chole", "track-a", "x7TDbyB4H9FOgRwUZDWl", "ot3-20261111-case1", "open-maxfac-hyled", "ot3-20261111-case2"];
if (!target) { console.error("usage: classify-room.mjs <caseId|--all> [--out DIR] [--force]\nA case id or --all is required."); process.exit(2); }
mkdirSync(out, { recursive: true });

const jiti = createJiti(import.meta.url, { alias: { "@": join(root, "src"), "server-only": join(root, "scripts/empty.cjs") } });
const { readCase, readNoteContext } = await jiti.import(join(root, "src/lib/read-case.ts"));
const { classifyRoom } = await jiti.import(join(root, "src/lib/note-agent/relevance.ts"));
const { buildCandidates, recordFacts, roomLineTexts } = await jiti.import(join(root, "src/lib/note-agent/extras.ts"));
const { ensureRoomClasses, roomClassFile } = await jiti.import(join(root, "src/lib/note-agent/room-class.ts"));
const { resolveSurgeonSheet } = await jiti.import(join(root, "src/lib/note-agent/surgeon.ts"));
const { heardTexts, readAiFile } = await jiti.import(join(root, "src/lib/op-note/server.ts"));

const cases = target === "--all" ? ALL : [target];
let failed = 0;
console.log("case                     lines heard  fact question order plan chat none | proposals before -> after | changed");
for (const id of cases) {
  const found = await readNoteContext(id).catch(() => null);
  const resolved = found ? resolveSurgeonSheet(found.manifest) : null;
  const pack = await readCase(id).catch(() => null);
  if (!found || !resolved || !pack) { console.log(`${id.padEnd(24)} FAILED unknown case`); failed += 1; continue; }
  const lineTexts = roomLineTexts(resolved.sheet, found.seed, pack.transcript, pack.events);
  const heard = heardTexts(await readAiFile(id));
  const lookup = await ensureRoomClasses(id, [...lineTexts, ...heard], { force: true });
  const facts = recordFacts(found.manifest, pack.meta);
  const before = buildCandidates(resolved.sheet, found.seed, pack.transcript, pack.events, facts);
  const after = buildCandidates(resolved.sheet, found.seed, pack.transcript, pack.events, facts, lookup);
  const room = (list) => list.filter((candidate) => /^[vle]/.test(candidate.id));
  const byClass = { fact: 0, question: 0, order: 0, plan: 0, chat: 0, none: 0 };
  const changed = [];
  const row = (text, from) => {
    const entry = lookup(text);
    byClass[entry?.class ?? "none"] += 1;
    const old = classifyRoom(text.replace(/^Report: /, ""));
    const now = entry?.class ?? "none";
    // The rules call a line a fact at four words or more, "short" under four.
    if ((old === "fact" || old === "short") !== (now === "fact") || (now !== "fact" && old !== "fact" && old !== "short" && old !== now)) changed.push({ text, old, new: now, section: entry?.section ?? null, from });
  };
  for (const text of lineTexts) row(text, "room");
  for (const text of heard) row(text, "draft");
  writeFileSync(join(out, `room-${id}.json`), JSON.stringify({ caseId: id, byClass, changed }, null, 1));
  const file = (await roomClassFile(id))?.split("/").slice(-2).join("/") ?? "memory";
  console.log(`${id.padEnd(24)} ${String(lineTexts.length).padStart(5)} ${String(heard.length).padStart(5)} ${String(byClass.fact).padStart(5)} ${String(byClass.question).padStart(8)} ${String(byClass.order).padStart(5)} ${String(byClass.plan).padStart(4)} ${String(byClass.chat).padStart(4)} ${String(byClass.none).padStart(4)} | ${String(room(before).length).padStart(6)} -> ${String(room(after).length).padEnd(6)} | ${changed.length}  file ${file}`);
  if (byClass.none) { console.log(`  ${byClass.none} line(s) have no verdict (model down or answer unreadable)`); failed += 1; }
}
process.exit(failed ? 1 : 0);
