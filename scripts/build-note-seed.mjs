#!/usr/bin/env node
// Builds derived/note_seed.json for a pack and declares manifest.note_agent. Deterministic: no model calls.
// Usage: node scripts/build-note-seed.mjs <packDir> [--emr file]
// Sources: meta.json, derived/role.json, derived/events.json, derived/timeline.json, captions.json, and the EMR facts file.
// Source words on every item: ot_note (the written record), heard (room record with a cite time), film (film caption or film event).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const emrAt = args.indexOf("--emr");
const emrPath = emrAt >= 0 ? args.splice(emrAt, 2)[1] : null;
const packDir = args[0] ? resolve(args[0]) : null;
if (!packDir || !existsSync(join(packDir, "manifest.json"))) {
  console.error("usage: build-note-seed.mjs <packDir> [--emr file]");
  process.exit(2);
}

const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
const meta = read(join(packDir, "meta.json")) ?? {};
const manifest = read(join(packDir, "manifest.json"));
const role = read(join(packDir, "derived/role.json"));
const events = read(join(packDir, "derived/events.json")) ?? [];
const timeline = read(join(packDir, "derived/timeline.json")) ?? [];
const clips = read(join(packDir, "derived/clips.json")) ?? [];
const captions = read(join(packDir, "captions.json"));
const emr = emrPath ? read(resolve(emrPath)) : null;

const SHEETS = {
  tkr: { file: "tkr-beat-sheet.json", test: /knee replacement|arthroplasty/i },
  open: { file: "open-facial-repair-beat-sheet.json", test: /facial|maxillofacial|commissure/i },
};
const procedureText = `${meta.procedure ?? ""} ${manifest.procedure ?? ""}`;
const key = Object.keys(SHEETS).find((name) => SHEETS[name].test.test(procedureText));
if (!key) {
  console.error("no beat sheet matches this procedure");
  process.exit(2);
}
const sheet = JSON.parse(readFileSync(join(here, "../lib/note-agent", SHEETS[key].file), "utf8"));
const slotIds = new Set(sheet.slots.map((slot) => slot.id));

// First matching rule wins. A rule with slot null drops the sentence.
const ROUTES = {
  tkr: [
    [null, /\b(?:time out|identity|shifted to the operation|positioned appropriately|prepared and draped|history was|history given|hand (?:pad|protection)|pillows?)\b/i],
    ["blood_loss", /\bblood loss\b/i],
    ["postop_plan", /\b(?:epidural infusion|continuous spo2|bp every)\b/i],
    ["complications", /\bcomplication|hypotension|pressure (?:fell|dipped)|saturation|spo2|nibp|ephedrine\b/i],
    ["antibiotic_txa", /\b(?:cefuroxime|cefazolin|antibiotic|tranexamic)\b/i],
    ["anaesthesia", /\b(?:spinal|epidural)\b/i],
    ["tourniquet", /\btourniquet\b/i],
    ["dressing", /\b(?:dressing|pico)\b/i],
    ["closure", /\b(?:closed in layers|haemostasis was secured|irrigated)\b/i],
    ["postop_plan", /\b(?:dvt|enoxaparin|physiotherapy|weight[- ]bearing|neurovascular|glucose|antihypertensive|hb, creatinine|postoperative recovery|recovery area)\b/i],
    ["findings", /\bpreoperative deformity\b/i],
    ["bone_cuts", /\b(?:bone cuts?|osteotomy|trial components|stability and range of motion)\b/i],
    ["approach", /\b(?:approach|exposed|angel wing|patellar tendon|incision|arthrotomy)\b/i],
    ["indication_side", /\b(?:bilateral|right knee (?:first|was operated)|sign-out)\b/i],
  ],
  open: [
    ["bone_dental", /\b(?:drill|rotary|alveolar bone)\b/i],
    ["mucosal_repair", /\bintraoral (?:mucosal )?(?:repair|closure)/i],
    ["debridement_irrigation", /\b(?:irrigat|debrid|cleans|syringe)/i],
    ["packing_drain", /\b(?:packing|gauze|hemosta|haemosta)/i],
    ["deep_repair", /\b(?:deep (?:facial )?(?:soft )?tissues?|layered|muscle)\b/i],
    ["skin_closure", /\b(?:external|skin|cutaneous)\b/i],
    ["mucosal_repair", /\b(?:mucos|intraoral (?:mucosal )?(?:repair|closure))/i],
    ["exploration", /\b(?:explor|dissect|expos|inspect|retract|mobili[sz]|periosteal|flap|traction|gingivobuccal)/i],
  ],
}[key];

const slotFor = (text) => {
  for (const [slot, pattern] of ROUTES) if (pattern.test(text)) return slot;
  return null;
};

const items = [];
const seen = new Set();
const norm = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const capital = (text) => text.trim().replace(/^./, (c) => c.toUpperCase()).replace(/([^.!?])$/, "$1.");
const add = (slot, text, source, t, value) => {
  if (!slot || !slotIds.has(slot) || !text?.trim()) return;
  const mark = `${slot}|${norm(text)}`;
  if (seen.has(mark)) return;
  seen.add(mark);
  items.push({ slot, text: capital(text), source, t_rel_ms: Number.isFinite(t) ? Math.round(t) : null, ...(value ? { value } : {}) });
};
const sentences = (text) => text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
const eventById = new Map(events.map((event) => [event.id, event]));

// ---- written record (EMR facts, TKR) and meta
if (key === "tkr" && emr?.ot_note) {
  const note = emr.ot_note;
  const names = note.surgery_name ?? [];
  const sides = (note.sides ?? []).join(" then ");
  const main = names.filter((name) => /replacement/i.test(name));
  const extra = names.filter((name) => !/replacement/i.test(name));
  if (main.length) add("indication_side", `${main.join("; ")}${sides ? ` (${sides})` : ""}`, "ot_note", null);
  for (const name of extra) add("extra_procedures", name, "ot_note", null);
  if (note.anaesthesia) add("anaesthesia", note.anaesthesia, "ot_note", null);
  const approach = [note.position, note.incision].filter(Boolean).join(". ");
  if (approach) add("approach", approach, "ot_note", null);
  if (note.blood_loss) add("blood_loss", `Blood loss ${note.blood_loss}.`, "ot_note", null, note.blood_loss);
  if (note.drain) add("drain", /^no$/i.test(note.drain) ? "No drain." : `Drain: ${note.drain}.`, "ot_note", null);
  if (note.postop_status) add("postop_plan", `Postop status ${note.postop_status.toLowerCase()}.`, "ot_note", null);

  // Implants: one line per side, or one line for both when the sides match. Cement goes to its own slot.
  const imp = note.implants ?? {};
  const bySide = Object.entries({ Right: imp.right, Left: imp.left }).filter(([, list]) => Array.isArray(list) && list.length);
  const parts = (list) => list.filter((item) => !/cement/i.test(item));
  const cement = (list) => list.filter((item) => /cement/i.test(item));
  const sameSides = bySide.length === 2 && JSON.stringify(bySide[0][1]) === JSON.stringify(bySide[1][1]);
  const groups = sameSides ? [["Both knees", bySide[0][1]]] : bySide.map(([side, list]) => [`${side} knee`, list]);
  for (const [label, list] of groups) {
    if (parts(list).length) add("implant", `${label}: ${imp.system ?? "implant"}; ${parts(list).map((item) => item[0].toLowerCase() + item.slice(1)).join("; ")}.`, "ot_note", null);
    for (const item of cement(list)) add("cement", `${label}: ${item}.`, "ot_note", null);
  }

  // Narrative: RIGHT:/LEFT:/Closure: paragraphs. A sentence the two sides share is written once as "Both knees".
  const perSentence = new Map();
  for (const paragraph of note.narrative ?? []) {
    const side = /^RIGHT:/i.test(paragraph) ? "right" : /^LEFT:/i.test(paragraph) ? "left" : null;
    for (const sentence of sentences(paragraph.replace(/^(?:RIGHT|LEFT|Closure):\s*/i, ""))) {
      if (/\b(?:implanted|cement|anaesthesia was administered)/i.test(sentence)) continue; // carried by the implant and cement lines
      const entry = perSentence.get(sentence) ?? { sides: new Set(), slot: slotFor(sentence) };
      if (side) entry.sides.add(side);
      perSentence.set(sentence, entry);
    }
  }
  for (const [sentence, entry] of perSentence) {
    const one = entry.sides.size === 1 ? [...entry.sides][0] : null;
    const named = one && sentence.toLowerCase().includes(`${one} knee`); // the sentence already says which knee
    const label = entry.sides.size === 2 ? "Both knees: " : one && !named ? `${one === "right" ? "Right" : "Left"} knee: ` : "";
    add(entry.slot, `${label}${label ? sentence.replace(/^./, (c) => c.toLowerCase()) : sentence}`, "ot_note", null);
  }
} else if (meta.procedure && !/not in this pack/i.test(meta.procedure)) {
  add(key === "open" ? "indication_wound" : "indication_side", meta.procedure.replace(/\s*\/\s*/g, ", ").replace(/\.?\s*Approach: open\.?$/i, ""), "ot_note", null);
}

// ---- role.json: orders are the written record; room rows with an event id are room audio at that time
if (role) {
  for (const order of role.orders_placed ?? []) add(slotFor(order), order, "ot_note", null);
  for (const order of role.orders_now ?? []) add(slotFor(order), order, "ot_note", null);
  const usedEvents = new Set();
  for (const row of role.what_changed ?? []) {
    const event = eventById.get(row.event_id);
    if (!event || event.kind !== "physio") continue;
    usedEvents.add(event.id);
    add("complications", row.text, "heard", event.t_start);
  }
  for (const row of role.room_record ?? []) {
    const event = eventById.get(row.event_id);
    if (!event || usedEvents.has(event.id) || !/^sv-/.test(event.id)) continue;
    usedEvents.add(event.id);
    // The sign-out line carries several statements; each clause goes to its own slot.
    const clauses = row.text.replace(/\.$/, "").split(/,\s*(?:and\s+)?/);
    const multi = /complication/i.test(row.text) && /blood loss/i.test(row.text);
    if (multi) {
      for (const clause of clauses) {
        if (/blood loss/i.test(clause)) add("blood_loss", clause.replace(/^.*?(?=expected blood loss)/i, "").replace(/^expected blood loss of about/i, "Expected blood loss about") + ", as said at sign-out.", "heard", event.t_start, clause.replace(/^.*blood loss (?:of )?(?:about )?/i, "").replace(/^expected\s+/i, "").trim());
        else if (/complication/i.test(clause)) add("complications", clause.replace(/^The team stated /i, "Stated at sign-out: "), "heard", event.t_start);
      }
    } else add(slotFor(row.text), row.text, "heard", event.t_start);
  }
}

// ---- timeline and events: room rows were taken above; film events are film
const eventAt = (item) => (item.events ?? []).map((id) => eventById.get(id)).find(Boolean)
  ?? events.find((event) => event.t_start === item.t_start && event.t_end === item.t_end);
for (const item of timeline) {
  const event = eventAt(item);
  if (event && /^sv-/.test(event.id) && role) continue; // already added from the room record
  const isFilm = event ? event.kind === "field" : false;
  add(slotFor(item.text), item.text, isFilm ? "film" : "heard", item.t_start);
}

// ---- film captions on the case clock (the reader's own rule: absolute case time or clip-local time)
for (const clip of captions?.clips ?? []) {
  const meta2 = clips.find((c) => c.id === clip.id || (c.media_filename && c.media_filename.endsWith(clip.file ?? "\0")));
  if (!meta2) continue;
  for (const cue of clip.captions ?? []) {
    if (!(cue.t_end_s > cue.t_start_s) || !cue.text?.trim()) continue;
    const absolute = cue.t_start_s >= meta2.t_start / 1000 && cue.t_end_s <= meta2.t_end / 1000;
    const t = (absolute ? cue.t_start_s : meta2.t_start / 1000 + cue.t_start_s) * 1000;
    const event = events.find((e) => t >= e.t_start && t < e.t_end);
    // The film event the cue falls in names the step better than a bare caption does.
    add(slotFor(event?.label ?? "") ?? slotFor(cue.text), cue.text, "film", t);
  }
}

items.sort((a, b) => sheet.slots.findIndex((s) => s.id === a.slot) - sheet.slots.findIndex((s) => s.id === b.slot) || (a.t_rel_ms ?? -1) - (b.t_rel_ms ?? -1));
writeFileSync(join(packDir, "derived/note_seed.json"), `${JSON.stringify({ sheet: sheet.id, items }, null, 2)}\n`);
manifest.note_agent = { case: manifest.case_id, sheet: sheet.id };
writeFileSync(join(packDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

const counts = { ot_note: 0, heard: 0, film: 0 };
for (const item of items) counts[item.source] += 1;
const filledSlots = new Set(items.map((item) => item.slot)).size;
console.log(`${manifest.case_id}: sheet ${sheet.id}, ${items.length} items (ot_note ${counts.ot_note}, heard ${counts.heard}, film ${counts.film}), ${filledSlots}/${sheet.slots.length} slots filled`);
