// Builds the private server data file from plan.json (clip order) and the case step lists. No gate answer is read or written.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
const NP = `${homedir()}/eta-data/orbox-staging/film/note-pilot`;
const plan = JSON.parse(readFileSync(`${NP}/surgeon2/plan.json`, "utf8"));
const OPS = {
  C118: ["op1", "Laparoscopic hernia repair, both sides (TAPP)"],
  C104: ["op2", "Laparoscopic hernia repair, right side (TAPP)"],
  C121: ["op3", "Laparoscopic hysterectomy"],
  C224: ["op4", "Total laparoscopic hysterectomy with removal of both tubes and ovaries"],
};
const ops = {};
for (const [c, [key, title]] of Object.entries(OPS)) {
  ops[key] = { title, steps: JSON.parse(readFileSync(`${NP}/round2/steplists/${c}.json`, "utf8")).steps.map((s) => s.name) };
}
const clips = plan.map((x) => ({ no: x.no, id: x.id, op: OPS[x.c][0] }));
writeFileSync(`${NP}/surgeon2/data.json`, JSON.stringify({ ops, clips }, null, 1));
console.log(clips.length, "clips", Object.keys(ops).join(" "));
