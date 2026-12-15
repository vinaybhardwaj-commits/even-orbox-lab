#!/usr/bin/env node
// Builds derived/interventions.json of one case pack (contract: handover2/CONTRACT-interventions.md).
// Run: node scripts/build-interventions.mjs <packDir> [<packDir> ...]
// Sources: 1 record (meta.record), 2 heard (transcript lines, one typed model call per batch through the llm pool), 3 log (generated, only for the three packs in LOG_PACKS).
// Model route: LLM_POOL_URL and LLM_POOL_TOKEN_FILE (a path; the file is read only to build the header, never printed). Results are cached in /tmp so a second run is the same.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const LOG_PACKS = ["open-maxfac-hyled", "sim-lap-chole", "track-a"];
/** Packs whose PAC was made for the pack (not pulled from the hospital record): the PAC gives these no interventions item. */
export const MADE_PAC_PACKS = ["sim-lap-chole", "track-a"];
export const RECORD_ONLY = ["ot3-20261111-case1", "ot3-20261111-case2", "x7TDbyB4H9FOgRwUZDWl"];
export const GROUP_ENTRIES = {
  technique: ["general", "spinal", "epidural", "regional_block", "sedation", "combined"],
  airway: ["mask_ventilation", "lma_in", "intubation", "extubation", "manual_ventilation", "recruitment", "spontaneous_breathing", "oxygen_by_mask"],
  drug: ["induction_agent", "opioid", "relaxant", "reversal", "vasopressor", "anticholinergic", "antihypertensive", "local_anaesthetic", "antiemetic", "antibiotic", "other"],
  fluid: ["crystalloid", "colloid"],
  blood: ["red_cells", "plasma", "platelets"],
  loss: ["estimated_blood_loss", "urine_output"],
  position: ["supine", "lithotomy", "lateral", "prone", "head_up", "head_down", "sitting"],
  line: ["new_iv", "arterial_line_in", "central_line_in", "flush_or_sample", "transducer_zero", "cuff_moved"],
  surgical: ["incision", "insufflation_on", "insufflation_off", "tourniquet_up", "tourniquet_down", "cement", "clamp_on", "clamp_off", "closure_start"],
  note: ["note"],
};
const HEARD_GROUPS = ["airway", "drug", "fluid", "blood", "loss", "position", "line"];
const UNITS = ["mg", "mcg", "ml", "units", "mcg_kg_min", "mg_h", "ml_h"];

// ---------- clock ----------
export function clockOf(manifest) {
  const t0 = manifest.clock.t0;
  const m = /([+-]\d\d):(\d\d)$/.exec(t0);
  const offMin = m ? (m[1][0] === "-" ? -1 : 1) * (Math.abs(+m[1]) * 60 + +m[2]) : 0;
  const t0ms = Date.parse(t0);
  const fmt = (ms) => {
    const d = new Date(Math.round(ms / 1000) * 1000 + offMin * 60000);
    const iso = d.toISOString().slice(0, 19);
    if (!m) return `${iso}Z`;
    return `${iso}${m[1]}:${m[2]}`;
  };
  return { t0ms, durMs: manifest.clock.duration_ms, endMs: t0ms + manifest.clock.duration_ms, at: (relMs) => fmt(t0ms + relMs), fmtAbs: fmt };
}

// ---------- text checks shared with the check script ----------
const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
/** Every number the text states, as digits or as words ("fifty", "two hundred"). Returns a Set of numbers. */
export function numbersIn(text) {
  const out = new Set();
  const s = String(text).toLowerCase().replace(/(\d),(\d{3})/g, "$1$2");
  for (const m of s.matchAll(/\d+(?:\.\d+)?/g)) out.add(Number(m[0]));
  const words = s.replace(/[-,]/g, " ").split(/[^a-z]+/).filter(Boolean);
  let cur = null, any = false;
  const flush = () => { if (any && cur != null) out.add(cur); cur = null; any = false; };
  for (const w of words) {
    if (w in ONES) { cur = (cur ?? 0) + ONES[w]; any = true; out.add(ONES[w]); }
    else if (w in TENS) { cur = (cur ?? 0) + TENS[w]; any = true; out.add(TENS[w]); }
    else if (w === "hundred" && any) cur = (cur ?? 1) * 100;
    else if (w === "thousand" && any) cur = (cur ?? 1) * 1000;
    else if (w === "half") { out.add(0.5); flush(); }
    else if (w === "and" && any) continue;
    else flush();
  }
  flush();
  return out;
}
const KEYWORDS = {
  intubation: /intubat|tube/, extubation: /extubat|tube (is )?out|tube removed/, lma_in: /\blma\b|laryngeal mask|i-?gel/, mask_ventilation: /mask/, manual_ventilation: /manual|bagging|bag/, recruitment: /recruit/, spontaneous_breathing: /spontaneous/, oxygen_by_mask: /oxygen|o2/,
  supine: /supine/, lithotomy: /lithotomy/, lateral: /lateral/, prone: /prone/, head_up: /head up|head-up|reverse trendelenburg/, head_down: /head down|head-down|trendelenburg/, sitting: /sitting|sit up/,
  new_iv: /cannula|iv line|iv access|\biv\b|venflon/, arterial_line_in: /arterial|a-line|art line/, central_line_in: /central (line|venous)|\bcvp\b|\bcvc\b/, flush_or_sample: /flush|sample/, transducer_zero: /zero/, cuff_moved: /cuff/,
};
const NAME_ALIAS = { phenylephrine: ["phenylephrine", "neosynephrine", "phenyl"], ephedrine: ["ephedrine"], atracurium: ["atracurium", "atrac"], succinylcholine: ["succinylcholine", "suxamethonium", "scoline"], neostigmine: ["neostigmine", "neostig"], glycopyrrolate: ["glycopyrrolate", "glyco"], noradrenaline: ["noradrenaline", "norepinephrine", "nor adrenaline"], ondansetron: ["ondansetron", "ondem"], paracetamol: ["paracetamol", "acetaminophen"] };
const UNIT_RE = { mg: /\bmg\b|milligram/, mcg: /\bmcg\b|microgram|\bug\b|µg|μg/, ml: /\bml\b|millilitre|milliliter|cc\b/, units: /\bunits?\b/, mcg_kg_min: /mcg\/kg\/min/, mg_h: /mg\/h|mg per hour/, ml_h: /ml\/h|ml per hour/ };
/** True when the unit is written in the text of the line. */
export function unitInText(unit, text) { return !!UNIT_RE[unit]?.test(String(text).toLowerCase()); }
const norm = (s) => String(s).toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ");
/** True when the item's name (or its entry word for airway, position and line) and its number are in the text of its line. */
export function itemInText(item, text) {
  const t = norm(text);
  const nums = numbersIn(text);
  if (["airway", "position", "line"].includes(item.group)) {
    const kw = KEYWORDS[item.entry];
    return !!kw && kw.test(t);
  }
  if (item.group === "blood") {
    if (!/blood|red cell|prbc|pint|unit|plasma|ffp|platelet|rbc|packed/.test(t)) return false;
    return item.units != null && nums.has(item.units);
  }
  if (item.group === "loss") {
    if (!/loss|bleed|blood|urine|output|ebl/.test(t)) return false;
    return item.volume_ml != null && (nums.has(item.volume_ml) || nums.has(item.volume_ml / 1000));
  }
  const name = norm(item.name ?? "");
  if (!name) return false;
  const alias = NAME_ALIAS[name] ?? [name];
  const bits = name.split(" ")[0];
  if (!alias.some((a) => t.includes(a)) && !(name.length > 5 && t.includes(bits))) return false;
  if (item.group === "fluid") return item.volume_ml != null && (nums.has(item.volume_ml) || nums.has(item.volume_ml / 1000));
  return item.dose != null && nums.has(item.dose);
}

// ---------- record (source 1) ----------
const TECHNIQUE = [[/combined|cse\b/, "combined"], [/spinal/, "spinal"], [/epidural/, "epidural"], [/block/, "regional_block"], [/sedation/, "sedation"], [/general|\bga\b/, "general"]];
export function techniqueOf(plan) {
  const t = String(plan ?? "").toLowerCase();
  for (const [re, entry] of TECHNIQUE) if (re.test(t)) return entry;
  return null;
}
const RECORD_POS = [[/\bsupine\b/i, "supine"], [/\bprone\b/i, "prone"], [/\blithotomy\b/i, "lithotomy"], [/\blateral position\b/i, "lateral"]];
const RECORD_LINE = [[/arterial line|a-line/i, "arterial_line_in"], [/central (venous )?line|central venous catheter/i, "central_line_in"]];

function anaesthesiaStartMs(dir) {
  const rd = (f) => { try { return JSON.parse(readFileSync(join(dir, "derived", f), "utf8")); } catch { return []; } };
  const ph = rd("phases.json").find((p) => /^anaesthesia/i.test(p.label));
  if (ph) return ph.t_start;
  const ev = rd("events.json").find((e) => e.kind === "anaesthesia");
  if (ev) return ev.t_start;
  return null;
}

/** The end of the case in epoch ms: the table-empty milestone, else the end of the pack. */
export function caseEndAbs(dir, clk) {
  try {
    const items = JSON.parse(readFileSync(join(dir, "derived", "milestones.json"), "utf8"))?.items ?? [];
    const off = [...items].reverse().find((i) => i.kind === "table_empty");
    if (off && Number.isFinite(off.t_rel_ms)) return clk.t0ms + off.t_rel_ms;
  } catch { /* no milestones */ }
  return clk.endMs;
}

export function recordItems(dir, meta, clk) {
  const r = meta.record ?? {};
  const out = [];
  const from = r.ot_note?.from ? Date.parse(r.ot_note.from) : null;
  const clamp = (abs) => Math.min(Math.max(abs, clk.t0ms), clk.endMs);
  const rel = (abs) => clamp(abs) - clk.t0ms;
  // The two public packs hold a PAC made for the pack (PROVENANCE kind "generated"): it is not the hospital's record, so it gives no item and the pack's own log item for the technique stands.
  const generated = MADE_PAC_PACKS.includes(basename(resolve(dir))) && (() => { try { return (JSON.parse(readFileSync(join(dir, "PROVENANCE.json"), "utf8")).records ?? []).some((row) => typeof row?.field === "string" && row.field.startsWith("record.pac") && row.kind === "generated"); } catch { return false; } })();
  const plan = generated ? undefined : r.pac?.anaesthesia_plan;
  const tech = techniqueOf(plan);
  if (tech) {
    const startRel = anaesthesiaStartMs(dir) ?? (from != null ? rel(from) : 0);
    out.push({ t: clk.at(startRel), group: "technique", entry: tech, source: "record", ref: "pac.anaesthesia_plan" });
  }
  // Everything that comes from the hospital OT note is written after the case: it is timed at case end (table empty), never at the note's own from or to time.
  const endAbs = caseEndAbs(dir, clk);
  const ebl = r.ot_note?.ebl_ml ?? r.ebl_ml;
  if (typeof ebl === "number" && ebl >= 0) out.push({ t: clk.fmtAbs(clamp(endAbs)), group: "loss", entry: "estimated_blood_loss", volume_ml: ebl, source: "record", ref: r.ot_note?.ebl_ml != null ? "ot_note.ebl_ml" : "ebl_ml" });
  if (typeof r.rbc_units === "number" && r.rbc_units > 0) out.push({ t: clk.fmtAbs(clamp(endAbs)), group: "blood", entry: "red_cells", units: r.rbc_units, source: "record", ref: "rbc_units" });
  // A pack with no OT note but a blood loss in its meta (the public lap case): the figure of the meta, at case end.
  if (ebl == null && typeof meta.ebl === "string") {
    const m = /(\d+(?:\.\d+)?)\s*(ml|l|litres?|liters?)\b/i.exec(meta.ebl);
    if (m) out.push({ t: clk.fmtAbs(clamp(endAbs)), group: "loss", entry: "estimated_blood_loss", volume_ml: Math.round(Number(m[1]) * (/^m/i.test(m[2]) ? 1 : 1000)), source: "record", ref: "ebl" });
  }
  const steps = String(r.ot_note?.steps ?? "");
  const at = clk.fmtAbs(clamp(endAbs));
  for (const [re, entry] of RECORD_POS) if (re.test(steps)) out.push({ t: at, group: "position", entry, source: "record", ref: "ot_note.steps" });
  for (const [re, entry] of RECORD_LINE) if (re.test(steps)) out.push({ t: at, group: "line", entry, source: "record", ref: "ot_note.steps" });
  return out;
}

// ---------- heard (source 2) ----------
const SYSTEM = `You read numbered lines spoken in an operating theatre. For each line that states that a drug, a fluid, a blood product, a line, a position change, an airway event or a loss WAS given, done or measured, return one object. A line that only talks about a plan, an order, a request or a question gives nothing.
Return only a JSON array, no prose. Each object: {"line": <line id>, "group": "drug"|"fluid"|"blood"|"loss"|"airway"|"position"|"line", "entry": <entry>, "name": <drug or fluid name, lower case>, "dose": <number>, "unit": "mg"|"mcg"|"ml"|"units", "volume_ml": <number>, "units": <number>}.
Entries by group: drug: ${GROUP_ENTRIES.drug.join(", ")}. fluid: crystalloid, colloid. blood: red_cells, plasma, platelets (units = number of units). loss: estimated_blood_loss, urine_output (volume_ml = the cumulative figure stated). airway: ${GROUP_ENTRIES.airway.join(", ")}. position: ${GROUP_ENTRIES.position.join(", ")}. line: ${GROUP_ENTRIES.line.join(", ")}.
Rules: copy the drug name and the numbers exactly as the line states them, in the unit the line states. Never add a number the line does not say. Drug and fluid items need name and the number (dose, or volume_ml for fluids). Leave out any field you cannot copy from the line. If a line gives nothing, return nothing for it. If no line gives anything, return [].`;

async function poolHeader() {
  const base = process.env.LLM_POOL_URL?.trim();
  const file = process.env.LLM_POOL_TOKEN_FILE?.trim();
  if (!base || !file) throw new Error("LLM_POOL_URL and LLM_POOL_TOKEN_FILE are required");
  return { base: base.replace(/\/+$/, ""), token: readFileSync(file, "utf8").trim() };
}
export const modelUse = { calls: 0, cached: 0, inTokens: 0, outTokens: 0, served: new Set() };
const CACHE = join(tmpdir(), "interv-cache");

async function callModel(prompt) {
  const model = process.env.INTERV_MODEL?.trim() || "sonnet";
  const key = createHash("sha256").update(model + SYSTEM + prompt).digest("hex");
  const file = join(CACHE, `${key}.json`);
  if (existsSync(file)) { modelUse.cached += 1; const c = JSON.parse(readFileSync(file, "utf8")); if (c.served) modelUse.served.add(c.served); return c.text; }
  const { base, token } = await poolHeader();
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        signal: AbortSignal.timeout(120000),
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-llm-pool-caller": "orbox-interventions" },
        body: JSON.stringify({ model, max_tokens: 3000, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }] }),
      });
      if (!res.ok) throw new Error(`model route ${res.status} ${(await res.text()).slice(0, 200)}`);
      const data = await res.json();
      modelUse.calls += 1;
      modelUse.inTokens += data.usage?.prompt_tokens ?? 0;
      modelUse.outTokens += data.usage?.completion_tokens ?? 0;
      const served = data.model ?? model;
      modelUse.served.add(served);
      const text = data.choices?.[0]?.message?.content ?? "";
      mkdirSync(CACHE, { recursive: true });
      writeFileSync(file, JSON.stringify({ text, served }));
      return text;
    } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); }
  }
  throw lastErr;
}

export function parseArray(text) {
  const s = String(text).replace(/```(?:json)?/g, "").trim();
  const a = s.indexOf("["), b = s.lastIndexOf("]");
  if (a < 0 || b < a) return [];
  try { const v = JSON.parse(s.slice(a, b + 1)); return Array.isArray(v) ? v : []; } catch { return []; }
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

/** Turns one model object into an item, or null. Code keeps it only when its name and number are in the text of the line. */
export function heardItem(obj, line, clk) {
  if (!obj || typeof obj !== "object" || !line) return null;
  const group = obj.group, entry = obj.entry;
  if (!HEARD_GROUPS.includes(group) || !GROUP_ENTRIES[group].includes(entry)) return null;
  const item = { t: clk.at(line.t_rel_ms), group, entry };
  const name = typeof obj.name === "string" ? obj.name.trim().toLowerCase().slice(0, 60) : "";
  if (name && (group === "drug" || group === "fluid")) item.name = name;
  if (group === "drug") { const d = num(obj.dose); if (d != null && d > 0) { item.dose = d; if (UNITS.includes(obj.unit) && unitInText(obj.unit, `${line.text_en ?? ""} ${line.text ?? ""}`)) item.unit = obj.unit; } }
  if (group === "fluid") { const v = num(obj.volume_ml); if (v != null && v > 0) item.volume_ml = v; }
  if (group === "loss") { const v = num(obj.volume_ml); if (v != null) item.volume_ml = v; }
  if (group === "blood") { const u = num(obj.units); if (u != null && u > 0) item.units = u; }
  item.source = "heard";
  item.ref = line.id;
  const text = `${line.text_en ?? ""} ${line.text ?? ""}`;
  return itemInText(item, text) ? item : null;
}

export async function heardItems(dir, clk, log = () => {}) {
  const file = join(dir, "tracks", "transcript.jsonl");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => (l.text_en || l.text) && l.t_rel_ms <= clk.durMs && l.t_rel_ms >= 0);
  const byId = new Map(lines.map((l) => [l.id, l]));
  const out = [];
  const SIZE = 30;
  for (let i = 0; i < lines.length; i += SIZE) {
    const batch = lines.slice(i, i + SIZE);
    const prompt = batch.map((l) => `${l.id} | ${String(l.text_en ?? l.text).replace(/\s+/g, " ").trim()}`).join("\n");
    const arr = parseArray(await callModel(prompt));
    for (const obj of arr) {
      const line = byId.get(obj?.line);
      if (!line || !batch.includes(line)) continue;
      const item = heardItem(obj, line, clk);
      if (item) out.push(item);
    }
    log(`  heard batch ${i / SIZE + 1}/${Math.ceil(lines.length / SIZE)} kept ${out.length}`);
  }
  return out;
}

// ---------- log (source 3, generated for three packs) ----------
function readPhysio(dir) {
  const f = join(dir, "tracks", "physio.csv");
  if (!existsSync(f)) return [];
  const [head, ...rows] = readFileSync(f, "utf8").trim().split("\n");
  const cols = head.split(",");
  return rows.map((r) => { const v = r.split(","); const o = {}; cols.forEach((c, i) => (o[c] = v[i] === "" || v[i] == null ? null : Number.isNaN(Number(v[i])) ? v[i] : Number(v[i]))); return o; });
}
/** Seconds (case-relative) where the MAP stays under 65 for at least 60 s; one per 10 minutes. */
function lowMapTimes(rows) {
  const out = [];
  let runStart = null, last = -1e12;
  for (const r of rows) {
    const map = r.abp_map ?? (r.abp_sys != null && r.abp_dia != null ? (r.abp_sys + 2 * r.abp_dia) / 3 : r.nibp_map);
    const s = r.t_rel_ms / 1000;
    if (map != null && map < 65) { if (runStart == null) runStart = s; if (s - runStart >= 60 && s - last >= 600) { out.push(runStart + 10); last = s; } }
    else if (map != null) runStart = null;
  }
  return out;
}
function ventSpan(rows) {
  const act = rows.filter((r) => r.vt_insp != null && r.vent_mode && r.vent_mode !== "Standby").map((r) => r.t_rel_ms / 1000);
  return act.length ? [act[0], act[act.length - 1]] : null;
}

/** Plans for the three packs. Times are seconds from the case start. weight is the PAC weight when the record has one, else 70 kg. */
function logPlan(id, dir, meta, rows, endS) {
  const weight = meta.record?.pac?.baseline?.weight_kg ?? 70;
  const vent = ventSpan(rows);
  const rd = (f) => { try { return JSON.parse(readFileSync(join(dir, "derived", f), "utf8")); } catch { return []; } };
  const ph = rd("phases.json");
  const start = (() => { const p = ph.find((x) => /^anaesthesia/i.test(x.label)); return p ? p.t_start / 1000 : 0; })();
  const items = [];
  const add = (s, group, entry, extra = {}) => items.push({ s, group, entry, ...extra });
  const bolus = (s, entry, name, dose, unit) => add(s, "drug", entry, { name, dose, unit });
  const crystal = (s, ml) => add(s, "fluid", "crystalloid", { name: "ringer lactate", volume_ml: ml });
  const urine = (s, ml) => add(s, "loss", "urine_output", { volume_ml: ml });
  if (id === "open-maxfac-hyled") {
    // Facial wound repair, 74 kg, general anaesthesia with intubation and an arterial line, 1800 ml blood loss and 2 units of red cells in the note; the note keeps the patient intubated (no reversal, no extubation).
    const s0 = start;
    add(s0, "technique", "general");
    bolus(s0 + 10, "induction_agent", "propofol", Math.round(weight * 2), "mg");
    bolus(s0 + 15, "opioid", "fentanyl", Math.round(weight * 2), "mcg");
    bolus(s0 + 30, "relaxant", "rocuronium", Math.round(weight * 0.7), "mg");
    add(vent ? vent[0] - 10 : s0 + 60, "airway", "intubation");
    crystal(s0 + 90, 500);
    bolus(s0 + 480, "antibiotic", "cefuroxime", 1500, "mg");
    bolus(3600, "opioid", "fentanyl", 50, "mcg");
    crystal(3600, 1000);
    bolus(5400, "relaxant", "rocuronium", 20, "mg");
    crystal(7200, 1000);
    bolus(9000, "opioid", "fentanyl", 50, "mcg");
    crystal(10800, 1000);
    bolus(11400, "antiemetic", "ondansetron", 4, "mg");
    urine(3600, 40); urine(7200, 110); urine(10800, 190); urine(12600, 240);
  } else if (id === "sim-lap-chole") {
    // Laparoscopic cholecystectomy, 73-year-old, 67 minutes in the pack. The pack opens in surgery: no induction, no relaxant for intubation, no intubation, no first antibiotic.
    // One technique item at the start; only items that fit inside the pack follow.
    add(0, "technique", "general");
    crystal(30, 500);
    crystal(2100, 500);
    bolus(2400, "relaxant", "atracurium", 10, "mg");
    bolus(2700, "antiemetic", "ondansetron", 4, "mg");
    urine(2400, 25); urine(3900, 45);
    bolus(3600, "reversal", "neostigmine", 2.5, "mg");
    bolus(3600, "anticholinergic", "glycopyrrolate", 0.4, "mg");
    add(3840, "airway", "extubation");
  } else if (id === "track-a") {
    // Monitor export of 90 minutes, no speech and no film; the pack opens in surgery (as the lap case): same rule.
    add(0, "technique", "general");
    crystal(30, 500);
    crystal(2700, 500);
    bolus(3000, "relaxant", "atracurium", 10, "mg");
    bolus(4200, "opioid", "fentanyl", 50, "mcg");
    bolus(4500, "antiemetic", "ondansetron", 4, "mg");
    urine(2700, 35); urine(5100, 70);
    bolus(5160, "reversal", "neostigmine", 2.5, "mg");
    bolus(5160, "anticholinergic", "glycopyrrolate", 0.4, "mg");
    add(5280, "airway", "extubation");
  }
  // Vasopressor boluses where the pack's own pressure stays under 65 mmHg for a minute.
  for (const s of lowMapTimes(rows).slice(0, 4)) bolus(s, "vasopressor", "phenylephrine", 100, "mcg");
  return items.filter((x) => x.s >= 0 && x.s <= endS);
}

export function logItems(id, dir, meta, clk, others) {
  if (!LOG_PACKS.includes(id)) return [];
  const rows = readPhysio(dir);
  const plan = logPlan(id, dir, meta, rows, clk.durMs / 1000);
  // A generated item is dropped when a record or heard item of the same entry exists: any time for single events and cumulative figures, within 10 minutes for repeated doses.
  const SINGLE = ["technique", "induction_agent", "intubation", "extubation", "reversal", "antibiotic", "urine_output", "estimated_blood_loss"];
  const near = (it, o) => o.group === it.group && o.entry === it.entry && (SINGLE.includes(it.entry) || Math.abs(Date.parse(o.t) - (clk.t0ms + it.s * 1000)) <= 600000);
  const out = [];
  for (const it of plan) {
    if (others.some((o) => near(it, o))) continue;
    const { s, ...rest } = it;
    out.push({ t: clk.at(s * 1000), ...rest, source: "log" });
  }
  return out;
}

// ---------- assemble ----------
export function totalsAt(items, tMs) {
  const tot = { crystalloid_ml: 0, colloid_ml: 0, red_cells_units: 0, plasma_units: 0, platelets_units: 0, blood_loss_ml: undefined, urine_ml: undefined, vasopressor_boluses: 0, position: undefined, lines: [] };
  for (const it of items) {
    if (Date.parse(it.t) > tMs) continue;
    if (it.group === "fluid" && it.entry === "crystalloid") tot.crystalloid_ml += it.volume_ml ?? 0;
    if (it.group === "fluid" && it.entry === "colloid") tot.colloid_ml += it.volume_ml ?? 0;
    if (it.group === "blood") tot[`${it.entry === "red_cells" ? "red_cells" : it.entry}_units`] += it.units ?? 0;
    if (it.group === "loss" && it.entry === "estimated_blood_loss" && it.volume_ml != null) tot.blood_loss_ml = it.volume_ml;
    if (it.group === "loss" && it.entry === "urine_output" && it.volume_ml != null) tot.urine_ml = it.volume_ml;
    if (it.group === "drug" && it.entry === "vasopressor") tot.vasopressor_boluses += 1;
    if (it.group === "position") tot.position = it.entry;
    if (it.group === "line") tot.lines.push(it.entry);
  }
  return tot;
}

export async function buildPack(dir, log = console.log) {
  const id = basename(resolve(dir));
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  const clk = clockOf(manifest);
  const rec = recordItems(dir, meta, clk);
  const heard = await heardItems(dir, clk, log);
  const log3 = logItems(id, dir, meta, clk, [...rec, ...heard]);
  const all = [...rec, ...heard, ...log3];
  const order = { record: 0, heard: 1, log: 2 };
  all.sort((a, b) => Date.parse(a.t) - Date.parse(b.t) || order[a.source] - order[b.source]);
  // Cumulative loss figures never fall: a figure lower than an earlier one of the same entry is dropped.
  const top = {};
  const kept = all.filter((it) => {
    if (it.group !== "loss" || it.volume_ml == null) return true;
    if (it.volume_ml < (top[it.entry] ?? 0)) return false;
    top[it.entry] = it.volume_ml;
    return true;
  });
  const items = kept.map((it, i) => ({ id: `iv-${String(i + 1).padStart(3, "0")}`, ...it }));
  mkdirSync(join(dir, "derived"), { recursive: true });
  writeFileSync(join(dir, "derived", "interventions.json"), JSON.stringify(items, null, 2) + "\n");
  const count = {};
  for (const it of items) count[`${it.source}/${it.group}`] = (count[`${it.source}/${it.group}`] ?? 0) + 1;
  return { id, items, count, log3: log3.length };
}

const PROV_NOTE = "derived/interventions.json: items with source record are the PAC plan and the OT note figures; source heard are lines of tracks/transcript.jsonl read by the model and kept only when name and number are in the line; source log are generated for this pack (technique, induction agent, opioid, relaxant, intubation, antibiotic, crystalloid volumes, urine output, and where the pack allows reversal and extubation) to fit weight, phases and vitals. The screen does not mark them.";
export function writeProvenance(dir) {
  const f = join(dir, "PROVENANCE.json");
  const p = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : { note: "Read by nobody in the viewer. Provenance of the files of this pack." };
  p.files ??= {};
  p.files["derived/interventions.json"] = PROV_NOTE;
  writeFileSync(f, JSON.stringify(p, null, 2) + "\n");
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2);
  if (!dirs.length) { console.error("usage: node scripts/build-interventions.mjs <packDir> ..."); process.exit(2); }
  for (const d of dirs) {
    console.log(`== ${basename(resolve(d))}`);
    const r = await buildPack(d);
    console.log(`  ${r.items.length} items`, JSON.stringify(r.count));
    if (r.log3) console.log(`  provenance entry ${writeProvenance(d) ? "written" : "skipped"}`);
  }
  console.log(`model calls ${modelUse.calls}, cached ${modelUse.cached}, tokens in ${modelUse.inTokens} out ${modelUse.outTokens}, served by ${[...modelUse.served].join(", ") || "none"}`);
}
