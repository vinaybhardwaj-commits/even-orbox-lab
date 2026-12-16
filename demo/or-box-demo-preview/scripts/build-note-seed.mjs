#!/usr/bin/env node
// Builds derived/note_seed.json for a pack and declares manifest.note_agent. Deterministic: no model calls.
// Usage: node scripts/build-note-seed.mjs <packDir> [--emr file]
// Sources: meta.json, derived/role.json, derived/events.json, derived/timeline.json, captions.json, and the EMR facts file.
// Source on every item: ot_note (a fact from the EMR file, nothing else), heard (cites a transcript line, `cite` = line id),
// film (film caption or film event), monitor (monitor or alarm event), none (cites nothing, e.g. a generated order: no mark).
// Room clock rule: "never follow the OT note, use the room clock". No time or duration from the EMR file is carried.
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
const emrRaw = emrPath ? read(resolve(emrPath)) : null;
const transcript = existsSync(join(packDir, "tracks/transcript.jsonl"))
  ? readFileSync(join(packDir, "tracks/transcript.jsonl"), "utf8").split("\n").flatMap((line) => { try { return line.trim() ? [JSON.parse(line)] : []; } catch { return []; } })
  : [];

// Keys read from the EMR facts file. Nothing else in that file is read.
const EMR_KEYS = {
  ot_note: ["surgery_name", "sides", "implants", "anaesthesia", "blood_loss", "drain", "dressing"],
  patient: ["age", "sex"],
};
// A clock time or a duration: 08:15, 8.15 pm, 85 minutes, 2 hrs, o'clock.
const CLOCK_OR_DURATION = /\b\d{1,2}[:.]\d{2}\b|\b\d+(?:\.\d+)?\s*(?:a\.?m\.?|p\.?m\.?|min(?:ute)?s?|hours?|hrs?|h|secs?|seconds?)\b|o'clock|\b(?:half|quarter) an hour\b/i;
const emrFacts = (value) => {
  if (!value) return null;
  const note = Object.fromEntries(EMR_KEYS.ot_note.filter((k) => value.ot_note && k in value.ot_note).map((k) => [k, value.ot_note[k]]));
  const patient = Object.fromEntries(EMR_KEYS.patient.filter((k) => value.patient && k in value.patient).map((k) => [k, value.patient[k]]));
  return { note, patient };
};
const emr = emrFacts(emrRaw);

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
    ["specimens", /\b(?:specimens?|histopath\w*)\b/i],
    ["counts", /\b(?:swab|sponge|needle|instrument)s? counts?\b|\bcounts? (?:is|are|was|were) (?:correct|tallied)\b/i],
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
    ["specimens", /\b(?:specimens?|histopath\w*)\b/i],
    ["counts", /\b(?:swab|sponge|needle|instrument)s? counts?\b|\bcounts? (?:is|are|was|were) (?:correct|tallied)\b/i],
    ["implants", /\b(?:implants?|mini-?plates?|screws?|mesh)\b/i],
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
// Said before the operation as an expectation or a plan, not as a recorded value.
const EXPECTATION = /\b(?:expected|expects?|expecting|anticipated|around|will be|should be|likely)\b/i;
// ... unless the same clause says it already happened.
const PAST = /\b(?:was|were|had been|lost|so far)\b/i;
// "No expected or unexpected complications": a statement of what is not expected, not a complication.
const NONE_EXPECTED = /\bno\b[^.]*\b(?:expected|anticipated|unexpected)\b[^.]*\bcomplications?\b|\bno complications? (?:are |were )?(?:expected|anticipated)\b/i;
const add = (slot, text, source, t, value, cite) => {
  if (!slot || !slotIds.has(slot) || !text?.trim()) return;
  if (slot === "complications" && source !== "monitor" && NONE_EXPECTED.test(text)) return;
  // A Heard item must cite a line the case holds, at a time inside the case.
  if (source === "heard" && (!cite || !lineById.has(cite) || !(t >= 0 && t <= (manifest.clock?.duration_ms ?? Infinity)))) return;
  const mark = `${slot}|${norm(text)}`;
  if (seen.has(mark)) return;
  seen.add(mark);
  items.push({ slot, text: capital(text), source, t_rel_ms: Number.isFinite(t) ? Math.round(t) : null, ...(cite ? { cite } : {}), ...(value ? { value } : {}) });
};
const eventById = new Map(events.map((event) => [event.id, event]));

// ---- written record: the whitelisted EMR facts only (TKR). An item whose text holds a clock time or duration is dropped.
const addEmr = (slot, text, value) => {
  if (CLOCK_OR_DURATION.test(text) || (value && CLOCK_OR_DURATION.test(value))) return;
  add(slot, text, "ot_note", null, value);
};
if (key === "tkr" && emr) {
  const note = emr.note;
  const names = Array.isArray(note.surgery_name) ? note.surgery_name : [];
  const sides = (Array.isArray(note.sides) ? note.sides : []).join(" then ");
  const main = names.filter((name) => /replacement/i.test(name));
  const extra = names.filter((name) => !/replacement/i.test(name));
  if (main.length) addEmr("indication_side", `${main.join("; ")}${sides ? ` (${sides})` : ""}`);
  const who = [emr.patient.age, emr.patient.sex].filter((part) => typeof part === "string" && part.trim()).join(" ");
  if (who) addEmr("indication_side", who);
  for (const name of extra) addEmr("extra_procedures", name);
  if (typeof note.anaesthesia === "string") addEmr("anaesthesia", note.anaesthesia);
  if (typeof note.blood_loss === "string") addEmr("blood_loss", `Blood loss ${note.blood_loss}.`, note.blood_loss);
  if (typeof note.drain === "string") addEmr("drain", /^no$/i.test(note.drain) ? "No drain." : `Drain: ${note.drain}.`);
  if (typeof note.dressing === "string") addEmr("dressing", note.dressing);

  // Implants: one line per side, or one line for both when the sides match. Cement goes to its own slot.
  const imp = note.implants ?? {};
  const bySide = Object.entries({ Right: imp.right, Left: imp.left }).filter(([, list]) => Array.isArray(list) && list.length);
  const parts = (list) => list.filter((item) => !/cement/i.test(item));
  const cement = (list) => list.filter((item) => /cement/i.test(item));
  const sameSides = bySide.length === 2 && JSON.stringify(bySide[0][1]) === JSON.stringify(bySide[1][1]);
  const groups = sameSides ? [["Both knees", bySide[0][1]]] : bySide.map(([side, list]) => [`${side} knee`, list]);
  for (const [label, list] of groups) {
    if (parts(list).length) addEmr("implant", `${label}: ${imp.system ?? "implant"}; ${parts(list).map((item) => item[0].toLowerCase() + item.slice(1)).join("; ")}.`);
    for (const item of cement(list)) addEmr("cement", `${label}: ${item}.`);
  }
} else if (meta.procedure && !/not in this pack/i.test(meta.procedure)) {
  // Not from the EMR file: no mark.
  add(key === "open" ? "indication_wound" : "indication_side", meta.procedure.replace(/\s*\/\s*/g, ", ").replace(/\.?\s*Approach: open\.?$/i, ""), "none", null);
}

// A speech event ("sv-") cites one transcript line. Its own cited lines (`lines`) come first; with none, the lines that overlap it.
// Within the candidates: a line inside the event span wins, then the largest overlap. A line that only touches the span edge never wins.
const lineById = new Map(transcript.map((line) => [line.id, line]));
const overlapOf = (line, event) => Math.min(line.t_end_ms ?? line.t_rel_ms, event.t_end) - Math.max(line.t_rel_ms, event.t_start);
const inside = (line, event) => line.t_rel_ms >= event.t_start && (line.t_end_ms ?? line.t_rel_ms) <= event.t_end;
// `hint` (the item's own words) breaks a tie between lines that are both inside the span: the line that says more of it wins.
const words = (text) => new Set(String(text ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3));
const citeOf = (event, hint = "") => {
  if (!event || !/^sv-/.test(event.id)) return undefined;
  const wanted = words(hint);
  const said = (line) => { const have = words(`${line.text_en ?? ""} ${line.text ?? ""}`); return [...wanted].filter((word) => have.has(word)).length; };
  const own = (Array.isArray(event.lines) ? event.lines : []).map((id) => lineById.get(id)).filter(Boolean);
  const pool = own.length ? own : transcript;
  const ranked = pool
    .map((line, order) => ({ line, order, inside: inside(line, event), overlap: overlapOf(line, event), said: said(line) }))
    .filter((entry) => own.length || entry.inside || entry.overlap > 0)
    .sort((a, b) => Number(b.inside) - Number(a.inside) || (a.inside && b.inside ? b.said - a.said : 0) || b.overlap - a.overlap || a.order - b.order);
  return ranked[0]?.line.id;
};
const spoken = (event, hint) => { const cite = citeOf(event, hint); return cite ? ["heard", event.t_start, cite] : ["none", null, undefined]; };

// ---- role.json: orders are the written record; room rows with an event id are room audio at that time
if (role) {
  for (const order of role.orders_placed ?? []) add(slotFor(order), order, "none", null);
  for (const order of role.orders_now ?? []) add(slotFor(order), order, "none", null);
  const usedEvents = new Set();
  for (const row of role.what_changed ?? []) {
    const event = eventById.get(row.event_id);
    if (!event || event.kind !== "physio") continue;
    usedEvents.add(event.id);
    add("complications", row.text, "monitor", event.t_start);
  }
  const TOPIC_SLOT = { blood_loss: "blood_loss", drain: "drain", antibiotic: "antibiotic_txa", anaesthesia: "anaesthesia", complications: "complications", dressing: "dressing", implant: "implant" };
  // A quantity with a unit near "blood loss" or "loss": the fallback when the row carries no structured value.
  const QUANTITY = /\bloss\b[^.;]{0,60}?(\d+(?:\.\d+)?(?:\s*(?:to|-|–)\s*\d+(?:\.\d+)?)?\s*(?:ml|cc|litres?|liters?|l)\b)/i;
  const lossValue = (row) => (typeof row.value === "string" && row.value.trim() ? row.value.trim() : row.text.match(QUANTITY)?.[1]);
  for (const row of role.room_record ?? []) {
    const event = eventById.get(row.event_id);
    if (!event || usedEvents.has(event.id) || !/^sv-/.test(event.id)) continue;
    usedEvents.add(event.id);
    // A sentence may carry several statements; each clause goes to its own slot.
    const clauses = row.text.replace(/\.$/, "").split(/,\s*(?:and\s+)?/);
    const [src, at, cite] = spoken(event, row.text);
    const topic = typeof row.topic === "string" ? row.topic : /\bblood loss\b|\bloss\b/i.test(row.text) && lossValue(row) ? "blood_loss" : null;
    const value = topic === "blood_loss" ? lossValue(row) : undefined;
    const hasComplication = /complication/i.test(row.text);
    if (topic === "blood_loss" && (value || hasComplication)) {
      // The clause that names the quantity is the blood-loss statement; a complication clause goes to its own slot.
      const lossClause = clauses.find((clause) => value && clause.includes(value)) ?? clauses.find((clause) => /\bloss\b/i.test(clause));
      // "Sign-out" is written only when the cited line is the sign-out.
      const signOut = (id) => /sign[- ]?out/i.test(lineById.get(id)?.text_en ?? lineById.get(id)?.text ?? "");
      for (const clause of clauses) {
        const clauseCite = spoken(event, clause)[2];
        if (clause === lossClause && value) {
          // A value said before the operation as an expectation is not a said value: no `value`, so nothing to reconcile.
          const before = clause.slice(0, clause.indexOf(value));
          if (EXPECTATION.test(before) && !PAST.test(before)) add("blood_loss", `Expected blood loss of ${value} was stated at the briefing.`, src, at, undefined, clauseCite);
          else add("blood_loss", clause.replace(/^.*?(?=blood loss)/i, "") + (hasComplication && signOut(clauseCite) ? ", as said at sign-out." : "."), src, at, value, clauseCite);
        } else if (/complication/i.test(clause)) add("complications", clause.replace(/^The team stated /i, signOut(clauseCite) ? "Stated at sign-out: " : ""), src, at, undefined, clauseCite);
      }
      if (!lossClause && value) add("blood_loss", `Blood loss ${value}.`, src, at, value, cite);
    } else {
      const slot = TOPIC_SLOT[topic] ?? slotFor(row.text);
      // The clause that routes to the slot says what the item is about; the cited line should say that.
      const hint = clauses.filter((clause) => slotFor(clause) === slot).join(" ") || row.text;
      add(slot, row.text, src, at, undefined, spoken(event, hint)[2] ?? cite);
    }
  }
}

// ---- timeline and events: room rows were taken above; film events are film
const eventAt = (item) => (item.events ?? []).map((id) => eventById.get(id)).find(Boolean)
  ?? events.find((event) => event.t_start === item.t_start && event.t_end === item.t_end);
for (const item of timeline) {
  const event = eventAt(item);
  if (event && /^sv-/.test(event.id) && role) continue; // already added from the room record
  if (event?.kind === "field") add(slotFor(event.label) ?? slotFor(item.text), item.text, "film", item.t_start);
  else if (event && (event.kind === "physio" || event.kind === "device")) add(slotFor(item.text), item.text, "monitor", item.t_start);
  else { const [src, at, cite] = spoken(event, item.text); add(slotFor(item.text), item.text, src, at, undefined, cite); }
}

// ---- film captions on the case clock (the reader's own rule: absolute case time or clip-local time)
for (const clip of captions?.clips ?? []) {
  const meta2 = clips.find((c) => c.id === clip.id || (c.media_filename && c.media_filename.endsWith(clip.file ?? "\0")));
  if (!meta2) continue;
  for (const cue of clip.captions ?? []) {
    if (!(cue.t_end_s > cue.t_start_s) || !cue.text?.trim()) continue;
    const absolute = cue.t_start_s >= meta2.t_start / 1000 && cue.t_end_s <= meta2.t_end / 1000;
    const t = (absolute ? cue.t_start_s : meta2.t_start / 1000 + cue.t_start_s) * 1000;
    // The film event the cue falls in (the narrowest one) gives the slot; the monitor-on and other long events do not.
    const event = events.filter((e) => e.kind === "field" && t >= e.t_start && t < e.t_end).sort((a, b) => (a.t_end - a.t_start) - (b.t_end - b.t_start))[0];
    // A timeline sentence for the same moment is already in the note; the caption is not added beside it.
    if (items.some((item) => item.source === "film" && Math.abs((item.t_rel_ms ?? -1e9) - t) < 1000)) continue;
    add(slotFor(event?.label ?? "") ?? slotFor(cue.text), cue.text, "film", t);
  }
}

items.sort((a, b) => sheet.slots.findIndex((s) => s.id === a.slot) - sheet.slots.findIndex((s) => s.id === b.slot) || (a.t_rel_ms ?? -1) - (b.t_rel_ms ?? -1));
writeFileSync(join(packDir, "derived/note_seed.json"), `${JSON.stringify({ sheet: sheet.id, items }, null, 2)}\n`);
manifest.note_agent = { case: manifest.case_id, sheet: sheet.id };
writeFileSync(join(packDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

const counts = { ot_note: 0, heard: 0, film: 0, monitor: 0, none: 0 };
for (const item of items) counts[item.source] += 1;
const filledSlots = new Set(items.map((item) => item.slot)).size;
console.log(`${manifest.case_id}: sheet ${sheet.id}, ${items.length} items (ot_note ${counts.ot_note}, heard ${counts.heard}, film ${counts.film}, monitor ${counts.monitor}, none ${counts.none}), ${filledSlots}/${sheet.slots.length} slots filled`);
