// Bench of isAnswer on the 125 labelled replies (A answer, F not an answer, D dictation for another element) of the FESS generic sheet.
// Run from the repo root: node scripts/bench-answer.mjs <pack dir with a manifest on the generic sheet> <rules|model|model-raw> <out.tsv>
// model needs LLM_POOL_URL and LLM_POOL_TOKEN or LLM_POOL_TOKEN_FILE (about USD 0.15 a run).
import { createJiti } from "jiti"; import { readFileSync, writeFileSync } from "node:fs";
const W = process.cwd();
const jiti = createJiti(import.meta.url, { alias: { "@": W + "/src" } });
const x = await jiti.import(W + "/src/lib/note-agent/extras.ts");
const na = await jiti.import(W + "/src/lib/note-agent.ts");
const rp = await jiti.import(W + "/src/lib/note-agent/reply.ts");
const ans = await jiti.import(W + "/src/lib/note-agent/answer.ts");
const m = JSON.parse(readFileSync(process.argv[2] + "/manifest.json", "utf8"));
const { sheet, noteCase } = x.resolveSheet(m);
// usage: node bench.mjs <pack dir> <rules|model|model-raw|auto> <out.tsv>
const mode = process.argv[3] ?? "rules";
const lat = [];
let judge;
if (mode === "model-raw") judge = async (q, e, r) => { const t = performance.now(); const v = await ans.modelVerdict(q, e, r); lat.push(performance.now() - t); return v ?? { answer: false, p: 0, miss: true }; };
else if (mode === "model") judge = async (q, e, r) => { const t = performance.now(); const v = await ans.modelAnswer(q, e, r); lat.push(performance.now() - t); return v; };
else judge = ans.rulesAnswer;
const common = [
  ["F","Okay, give me two minutes."],["F","Give me 5 minutes."],["F","Not now."],["F","I don't know, ask me later."],["F","Never mind."],
  ["F","No, wait."],["F","Bloody hell, suction please."],["F","Haan ek minute ruko."],["F","Not sure, let me check with the team."],["F",""],
  ["F","Shit."],["F","Hmm, okay, one more thing."],["D","Closure was done in layers with Vicryl 3-0."],
];
const Q = {
  surgeon_assistants: [...common,
    ["A","Dr Mehra and Dr Kulkarni."],["A","Mehra."],["A","Kulkarni and Iyer."],["A","Same as before."],["A","The usual team, Rohan and Priya."],
    ["A","haan, Dr Mehra assisted, aur scrub sister Anita thi."],["A","Actually it was Dr Iyer, not Dr Kulkarni."],["A","Nobody, I did it alone."],
    ["A","Mehra assisted me, and the scrub nurse was Anita, she has been with us for years and knows the setup very well."],["A","rohan"],["A","Yes, Dr Mehra."],["A","Fellow assisted."]],
  anaesthesia: [...common,
    ["A","General anaesthesia."],["A","GA with ETT."],["A","Spinal."],["A","Same as before."],["A","General, tube, Dr Rao gave it."],
    ["A","GA tha, intubated."],["A","Correction, it was TIVA, not gas."],["A","LMA."],["A","Under GA with an oral tube, uneventful induction, the airway was grade one."],["A","Local with sedation."],["A","TIVA."],["A","Regional block."]],
  drains: [...common,
    ["A","No drain."],["A","None."],["A","Yes."],["A","Yes, one drain."],["A","Nahi."],
    ["A","No."],["A","Same as before."],["A","Actually yes, a 14 French drain on the left."],["A","Nasal packing only, no drain."],["A","Nope."],["A","Drain nahi dala."],["A","Merocel on both sides."]],
  blood_loss: [...common,
    ["A","About 200 mL."],["A","200 ml."],["A","Minimal."],["A","Negligible."],["A","Around two hundred."],
    ["A","Less than 50."],["A","Same as before."],["A","Correction, 300 mL, not 200."],["A","Thoda sa, about 100 ml."],["A","Very little."],["A","Nil."],["A","Approximately 150 cc."]],
  counts: [...common,
    ["A","Yes."],["A","Yes, correct."],["A","Correct."],["A","All correct."],["A","Counts were correct."],
    ["A","Haan, sab theek."],["A","Swab and instrument counts correct."],["A","Yeah."],["A","Verified twice."],["A","Yes, complete."],["A","No, one swab missing, X-ray done."],["A","Same as before."]],
};

const base = x.startState(noteCase, sheet, null, []);
const wrong = { filedWrongF: 0, filedWrongD: 0, answerMissed: 0, fPlacedElsewhere: 0, fNotPlaced: 0, fDropped: 0 }; const rows = [];
for (const [id, replies] of Object.entries(Q)) {
  const slot = sheet.slots.find((s) => s.id === id);
  const asked = x.markAsked(base, slot);
  for (const [want, text] of replies) {
    const kind = text.trim() ? await rp.classifyReply(sheet, asked, text, judge) : "empty-400";
    let out = "dropped", under = null;
    if (kind === "answer") out = "filed-asked";
    else if (kind === "dictation") {
      const n = na.keywordUpdate(sheet, asked, text, text, true);
      const added = n.lines.slice(asked.lines.length).map((l) => l.slot);
      if (n.slots[id] !== asked.slots[id] && n.slots[id] !== "asked") out = "filed-asked";
      else if (added.includes(id)) { out = "filed-asked"; }
      else if (added.length) { out = "placed"; under = added.join(","); }
      else out = "not-placed";
    }
    let err = "";
    if (want === "F" && out === "filed-asked") { err = "F-FILED-ASKED"; wrong.filedWrongF++; }
    if (want === "D" && out === "filed-asked") { err = "D-FILED-ASKED"; wrong.filedWrongD++; }
    if (want === "A" && out !== "filed-asked") { err = "A-MISSED"; wrong.answerMissed++; }
    if (want === "F" && out === "placed") wrong.fPlacedElsewhere++;
    if (want === "F" && out === "not-placed") wrong.fNotPlaced++;
    if (want === "F" && (out === "dropped")) wrong.fDropped++;
    rows.push(`${id}\t${want}\t${kind}\t${out}${under ? ":" + under : ""}\t${err}\t${text}`);
  }
}
writeFileSync(process.argv[4], rows.join("\n") + "\n");
lat.sort((a, b) => a - b);
const q = (p) => lat.length ? Math.round(lat[Math.min(lat.length - 1, Math.ceil(p * lat.length) - 1)]) : null;
const total = Object.values(Q).flat();
console.log(mode, JSON.stringify(wrong), "A", total.filter((r) => r[0] === "A").length, "F", total.filter((r) => r[0] === "F").length, "D", total.filter((r) => r[0] === "D").length, "lat n", lat.length, "median", q(0.5), "p95", q(0.95), JSON.stringify(ans.modelUse));
