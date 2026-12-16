#!/usr/bin/env node
// Turns hospital export rows (Metabase JSON) into record contract v2 facts, for scripts/apply-record.mjs.
// Usage: node scripts/pull-record.mjs <metabase-dir> [--out facts.json] [--case <id>]
//   <metabase-dir>/<case id>/{pac,ot_note,progress,transfers,labs,booking}.json, each a list of row objects (a missing file is skipped).
//   KX template rows hold their fields in a component_json string; it is parsed and its fields read by code.
//   pac.json may hold the PAC rows of SEVERAL encounters of the patient (a PAC is made before admission, often on an OP encounter, not the IP encounter of the
//   surgery). The row used is the latest finalised PAC made before the operation (the OT note's start time; with no OT note, the latest PAC). A PAC made
//   after the operation start is never used. A row is finalised when its status says so or it names who finalised it; when no row carries either mark, all are.
// Prints a count-only report (codes of unmapped fields, never values). Facts go to --out, or stdout when --out is not given.
// Rules: a field with no value is left out (never "" and never 0). Every field it cannot map is kept under record.raw.<form>.<code>.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const FORMS = ["pac", "ot_note", "progress", "transfers", "labs", "booking"];

// ---- field readers ----------------------------------------------------------------------------------------------------------
const present = (v) => v !== null && v !== undefined && !(typeof v === "string" && v.trim() === "") && !(Array.isArray(v) && v.length === 0);
const clean = (s) => s.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
const text = (v) => {
  if (!present(v)) return null;
  if (typeof v === "string") {
    const t = clean(v);
    if (/^\[.*\]$/s.test(t)) { try { const a = JSON.parse(t); if (Array.isArray(a)) return text(a); } catch { /* plain text that starts with a bracket */ } }
    return t === "" ? null : t;
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) { const parts = v.map(text).filter(Boolean); return parts.length ? parts.join(", ") : null; }
  return null;
};
const num = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const m = typeof v === "string" ? v.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/) : null;
  return m ? Number(m[0]) : null;
};
const list = (v) => {
  if (!present(v)) return null;
  const items = (Array.isArray(v) ? v : String(v).split(/[\n;]+/)).map(text).filter(Boolean);
  return items.length ? items : null;
};
const istIso = (ms) => `${new Date(ms + 330 * 60000).toISOString().slice(0, 19)}+05:30`;
/** ISO time with offset kept; a bare local time is read as IST (the hospital clock). null when not a time. */
const iso = (v) => {
  const s = text(v);
  if (!s) return null;
  if (/^\d{12,13}$/.test(s)) return istIso(Number(s));
  const bare = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s);
  const d = new Date(bare ? `${s.replace(" ", "T")}${s.length === 16 ? ":00" : ""}+05:30` : s);
  return Number.isNaN(d.getTime()) ? null : bare ? `${s.replace(" ", "T").slice(0, 16)}${s.length === 16 ? ":00" : s.slice(16)}+05:30` : s.includes("T") || /[+-]\d{2}:?\d{2}$|Z$/.test(s) ? s : d.toISOString();
};

/** A row as { code: value }. component_json (string or object; a map or a list of {code|key|id|name, value}) is flattened in. */
function fieldsOf(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) if (k !== "component_json") out[k] = v;
  let c = row.component_json;
  if (typeof c === "string") { try { c = JSON.parse(c); } catch { c = null; } }
  const put = (k, v) => { if (k !== undefined && k !== null && String(k) !== "") out[String(k)] = v; };
  if (Array.isArray(c)) {
    for (const f of c) if (f && typeof f === "object") put(f.code ?? f.key ?? f.id ?? f.name ?? f.field, f.valueString ?? f.value ?? f.valueInteger ?? f.valueDecimal ?? f.valueBoolean ?? f.valueDateTime ?? f.val ?? f.answer);
  } else if (c && typeof c === "object") {
    for (const [k, v] of Object.entries(c)) put(k, v && typeof v === "object" && !Array.isArray(v) && "value" in v ? v.value : v);
  }
  return out;
}
const pick = (f, ...names) => {
  for (const n of names) { const hit = Object.keys(f).find((k) => k.toLowerCase() === n.toLowerCase()); if (hit !== undefined && present(f[hit])) return { code: hit, value: f[hit] }; }
  return null;
};
const get = (f, used, ...names) => {
  const hit = pick(f, ...names);
  for (const n of names) for (const k of Object.keys(f)) if (k.toLowerCase() === n.toLowerCase()) used.add(k); // every alias present is read
  return hit ? hit.value : null;
};

const loadRows = (path) => {
  if (!existsSync(path)) return null;
  const data = JSON.parse(readFileSync(path, "utf8"));
  const rows = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : Array.isArray(data?.data) ? data.data : [];
  return rows.filter((r) => r && typeof r === "object" && !Array.isArray(r));
};
const stamp = (f) => iso(pick(f, "updated_at", "modified_at", "created_at", "created_on", "date")?.value) ?? "";
const latest = (rows) => rows.map((r) => ({ f: fieldsOf(r), at: "" })).map((x) => ({ ...x, at: stamp(x.f) })).sort((a, b) => a.at.localeCompare(b.at));

// ---- the mappers ------------------------------------------------------------------------------------------------------------
const GENERIC = ["_id", "_path", "_doc_id", "_create_time", "_update_time", "_collection_name", "_parent_path", "_parent_id", "_parent_doc_id", "_backfill_version", "x_trace_id", "x_trace_metadata", "uid", "hospital_uid", "facility_id", "fetched_at", "raw_record", "template_json", "template_id", "template_type", "template_version", "g_creation_time", "g_modify_time", "title", "patient_name", "patient_mobile", "patient_age", "patient_gender", "patient_type", "admitting_doctor", "admitting_doctor_id", "current_treating_doctor", "current_treating_doctor_id", "ordering_doctor_name", "ordering_doctor_id", "finalized_by_username", "ward", "bed_no", "modified_at", "role", "module", "specialisation", "specialisation_code", "speciality", "speciality_code", "template_name", "uhid", "encounter_id", "visit_id", "patient_id", "id", "created_at", "updated_at", "modified_at", "created_on", "created_by", "form", "template", "template_name", "date", "status", "version"];
/** Section titles (TF-, TMP- codes) and "false" values are not facts: never stored. */
const notFact = (k, v) => /^(TF|TMP)-/i.test(k) || String(text(v) ?? "").toLowerCase() === "false";
// A form with many rows (progress, transfers, labs) keeps every row: raw.<form> is the list of the rows' unmapped fields. A single-row form (pac, ot_note) is one object.
const MANY = new Set(["progress", "transfers", "labs"]);
const setRaw = (raw, form, f, used) => {
  const row = {};
  for (const [k, v] of Object.entries(f)) if (!used.has(k) && !GENERIC.includes(k.toLowerCase()) && present(v) && !notFact(k, v)) row[k] = v;
  if (!Object.keys(row).length) return;
  if (MANY.has(form)) { raw[form] ??= []; raw[form].push(row); } else { raw[form] ??= {}; Object.assign(raw[form], row); }
};
const compact = (o) => { for (const k of Object.keys(o)) { const v = o[k]; if (v && typeof v === "object" && !Array.isArray(v)) { compact(v); if (!Object.keys(v).length) delete o[k]; } else if (!present(v)) delete o[k]; } return o; };

/** True for a form row that was finalised: its status is, as a whole, "final", "finalised", "finalized", "complete", "completed" or "signed" (any case); a status with "in", "not" or "draft" in it ("Incomplete", "Not finalised", "Draft") is not. Or it names who finalised it, or says so in a flag. */
const FINAL_STATUS = /^(?:final|finali[sz]ed|complete|completed|signed)$/i;
export const isFinal = (f) => FINAL_STATUS.test(String(pick(f, "status", "form_status", "state")?.value ?? "").trim()) || present(pick(f, "finalized_by_username", "finalised_by", "finalized_by")?.value) || String(pick(f, "is_finalized", "is_finalised", "finalized", "finalised")?.value ?? "").toLowerCase() === "true";

/** The time a PAC row was made: its form date or created_at first, then updated_at (a PAC made before the operation and edited after it still counts as made before it). */
const pacStamp = (f) => iso(pick(f, "date", "created_at", "created_on")?.value) ?? iso(pick(f, "updated_at", "modified_at")?.value) ?? "";

/** The one PAC row to use: the latest finalised one made before the operation start `opAt` (ISO or null). A row with no time counts only when no row has one. */
export function choosePac(rows, opAt) {
  const all = rows.map((r) => ({ f: fieldsOf(r), at: "" })).map((x) => ({ ...x, at: pacStamp(x.f) })).sort((a, b) => a.at.localeCompare(b.at));
  const final = all.filter((x) => isFinal(x.f));
  const pool = final.length ? final : all;
  const limit = opAt ? Date.parse(opAt) : NaN;
  const stamped = pool.filter((x) => x.at && Number.isFinite(Date.parse(x.at)));
  if (stamped.length) {
    const before = Number.isFinite(limit) ? stamped.filter((x) => Date.parse(x.at) <= limit) : stamped;
    return before.length ? [before.reduce((a, b) => (Date.parse(b.at) >= Date.parse(a.at) ? b : a))] : [];
  }
  return Number.isFinite(limit) ? [] : pool.slice(-1);
}

/** The start of the operation from the OT note rows, ISO, or null. */
const operationStart = (rows) => (rows ?? []).map((r) => iso(pick(fieldsOf(r), "ot-from", "ot_from")?.value)).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;

function mapPac(rows, rec, raw, opAt = null) {
  if (!rows?.length) return;
  const pac = {};
  for (const { f, at } of choosePac(rows, opAt)) {
    const used = new Set();
    const asaRaw = text(get(f, used, "WWW8S", "asa"));
    const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
    const asa = asaRaw ? (ROMAN[asaRaw.replace(/^asa\s*/i, "").replace(/[^IVXivx]/g, "").toUpperCase()] ?? num(asaRaw)) : null;
    if (asa !== null && asa >= 1 && asa <= 6) pac.asa = asa;
    const plan = text(get(f, used, "Q8888", "anaesthesia_plan", "anaesthesia_type"));
    if (plan) pac.anaesthesia_plan = plan;
    const lines = (v) => { const t = Array.isArray(v) ? text(v) : text(v); return t; };
    const set = (key, v) => { if (v) pac[key] = v; };
    for (const [key, names, as] of [["comorbidities", ["comorbidities", "comorbidity"], list], ["investigations", ["investigations"], list], ["fasting", ["Q2D5F", "fasting", "npo"], text], ["diagnosis", ["iu87"], text], ["planned_operation", ["za"], text], ["history", ["Q9D5V2"], text], ["cardiac", ["poiuyt"], text], ["lungs", ["s85da"], text], ["examination", ["OKGS"], text], ["plan", ["QQQWWW_g"], text]]) set(key, as(get(f, used, ...names)));
    const allergies = ["Allergies220", "Allergies221", "Allergies222", "allergies", "allergy"].flatMap((k) => list(get(f, used, k)) ?? []);
    if (allergies.length) pac.allergies = [...new Set(allergies)];
    const meds = [...(list(get(f, used, "Q6D5F")) ?? []), ...(list(get(f, used, "SC85FA")) ?? []), ...(list(get(f, used, "medications", "long_term_medication")) ?? [])];
    if (meds.length) pac.medications = [...new Set(meds)];
    set("premedication", text(get(f, used, "premedication", "premed")));
    const airway = [text(get(f, used, "OKDLKD", "airway", "mallampati")), text(get(f, used, "Others  Specify"))].filter(Boolean);
    if (airway.length) pac.airway = airway.join(". ");
    // k8976: a JSON list of { name, value, units }
    let vitals = [];
    try { const raw8 = get(f, used, "k8976"); const parsed = typeof raw8 === "string" ? JSON.parse(raw8) : raw8; vitals = Array.isArray(parsed) ? parsed : []; } catch { vitals = []; }
    const BASE = { "bp(systolic)": "sbp", "bp(diastolic)": "dbp", "pulse rate": "hr", spo2: "spo2", weight: "weight_kg", height: "height_cm", "respiratory rate": "rr", temperature: "temp" };
    for (const v of vitals) {
      const key = BASE[String(v?.name ?? "").trim().toLowerCase()]; const n = num(v?.value);
      if (!key || n === null || n <= 0) continue;
      (pac.baseline ??= {})[key] = n;
      if (key === "temp" && text(v.units)) pac.baseline.temp_unit = text(v.units);
    }
    const base = { sbp: num(get(f, used, "sbp", "bp_sys")), dbp: num(get(f, used, "dbp", "bp_dia")), hr: num(get(f, used, "hr", "pulse")), spo2: num(get(f, used, "spo2")), weight_kg: num(get(f, used, "weight_kg", "weight")) };
    for (const [k, v] of Object.entries(base)) if (v !== null && v > 0) (pac.baseline ??= {})[k] = v;
    void lines;
    const age = num(get(f, used, "Age")); if (age !== null && age > 0 && age < 130) rec.age_years = age;
    if (at) pac.date = at;
    pac.source = `PAC${at ? `, ${at}` : ""}`;
    setRaw(raw, "pac", f, used);
    const u = text(get(f, used, "uhid")); if (u) rec.uhid = u;
    const e = text(get(f, used, "encounter_id", "visit_id")); if (e) rec.encounter_id = e;
  }
  if (Object.keys(pac).length > 1) { rec.pac = pac; if (pac.asa) { rec.asa = pac.asa; rec.asa_source = pac.source; } }
}

function mapOtNote(rows, rec, raw) {
  if (!rows?.length) return;
  const note = {};
  for (const { f, at } of latest(rows)) {
    const used = new Set();
    const set = (key, v) => { if (v !== null && v !== undefined) note[key] = v; };
    set("procedure", text(get(f, used, "surgery-name", "surgery_name", "procedure")));
    set("from", iso(get(f, used, "ot-from", "ot_from")));
    set("to", iso(get(f, used, "ot-to", "ot_to")));
    const eblText = text(get(f, used, "cksnc", "ebl_ml"));
    const ebl = num(eblText);
    if (ebl !== null && ebl > 0) { note.ebl_ml = ebl; note.ebl_text = eblText; }
    const given = text(get(f, used, "KSNC"))?.toUpperCase();
    if (given === "YES") note.blood_given = true; else if (given === "NO") note.blood_given = false;
    set("steps", text(get(f, used, "ot_no")));
    set("surgeon", text(get(f, used, "surgeon", "surgeaon_ot_notes")));
    set("anaesthetist", text(get(f, used, "anaesthetist", "ans")));
    const assistants = [text(get(f, used, "ot_asst")), text(get(f, used, "assist_notes"))].filter(Boolean);
    set("assistants", assistants.length ? [...new Set(assistants)].join(", ") : undefined);
    const side = String(text(get(f, used, "right-left")) ?? "").toLowerCase();
    set("side", /left/.test(side) ? "left" : /right/.test(side) ? "right" : undefined);
    set("position", text(get(f, used, "ptnt_position")));
    set("incision", text(get(f, used, "incision-plan")));
    const equip = (text(get(f, used, "special-equpiments")) ?? "").split(/\n+/).map((l) => l.trim()).filter((l) => l && !/^\d+\s*[.)]?$/.test(l));
    set("equipment", equip.length ? equip.join("\n") : undefined);
    set("findings", text(get(f, used, "opfinf", "findings")));
    set("drains", text(get(f, used, "drains", "drain")));
    set("specimens", text(get(f, used, "specimens")));
    set("implants", text(get(f, used, "implants")));
    set("complications", text(get(f, used, "complications")));
    const orders = (text(get(f, used, "JHBSC", "post_op_orders")) ?? "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
    if (orders.length) note.post_op_orders = orders;
    if (at) note.source = `OT note, ${at}`;
    setRaw(raw, "ot_note", f, used);
    const u = text(get(f, used, "uhid")); if (u) rec.uhid = u;
    const e = text(get(f, used, "encounter_id", "visit_id")); if (e) rec.encounter_id = e;
  }
  if (Object.keys(note).length) {
    rec.ot_note = note;
    if (note.ebl_ml) { rec.ebl_ml = note.ebl_ml; rec.ebl_source = note.source ?? "OT note"; }
    if (note.drains) { rec.drain = note.drains; rec.drain_source = "OT note"; }
  }
}

const FLAGS = { h: "high", high: "high", "↑": "high", l: "low", low: "low", "↓": "low" };
function entriesOf(rows, kind, raw, form) {
  const out = [];
  let dropped = 0;
  for (const r of rows ?? []) {
    const f = fieldsOf(r);
    const used = new Set();
    const created = iso(get(f, used, "at", "time", "datetime", "created_at", "transfer_time", "result_time", "date"));
    // The clinical time the doctor stated wins when it falls within 24 hours of the row's creation; else the row time.
    const stated = kind === "progress_note" ? iso(get(f, used, "progressnote_date_time")) : null;
    const at = created && stated && Math.abs(Date.parse(stated) - Date.parse(created)) <= 24 * 3600 * 1000 ? stated : created;
    if (!at) { dropped += 1; continue; }
    const e = { at, kind };
    const author = kind === "transfer" ? null : text(get(f, used, "author", "created_by", "doctor", "user", "created_by_name")); if (author) e.author = author;
    const role = text(get(f, used, "role", "designation", "created_by_role")); if (role) e.role = role;
    const body = text([get(f, used, "text", "progress_note", "T-3"), get(f, used, "T-35")].map(text).filter(Boolean).join("\n") || get(f, used, "note", "remarks", "description")); if (body) e.text = body;
    if (kind === "transfer") { const why = text(get(f, used, "transfer_reason")); if (why) e.text = why; }
    const ward = text(get(f, used, "ward", "to_ward", "location")); if (ward) e.ward = ward;
    const bed = text(get(f, used, "bed", "to_bed", "bed_no")); if (bed) e.bed = bed;
    const name = text(get(f, used, "name", "test_name", "test", "parameter")); if (name) e.name = name;
    const raw_value = get(f, used, "value", "result");
    if (present(raw_value)) { const n = typeof raw_value === "number" ? raw_value : /^-?\d+(\.\d+)?$/.test(String(raw_value).trim()) ? Number(raw_value) : null; e.value = n ?? text(raw_value); }
    const unit = text(get(f, used, "unit", "uom")); if (unit) e.unit = unit;
    used.add("type"); const flag = FLAGS[String(get(f, used, "flag", "abnormal_flag") ?? "").trim().toLowerCase()]; if (flag) e.flag = flag;
    if (kind === "transfer" && (/discharg/i.test(`${f.type ?? f.event ?? f.transfer_type ?? ""} ${e.ward ?? ""}`) || String(f.isDischarge).toLowerCase() === "true")) { e.kind = "discharge"; used.add("event"); }
    setRaw(raw, form, f, used);
    out.push(e);
  }
  return { out, dropped };
}

// ---- the booking ----------------------------------------------------------------------------------------------------------
const BOOKING_TYPES = { GA: "GA", SA: "SA", CSEA: "CSEA", CAEA: "CAEA", BLOCK: "BLOCK", LA: "LA", GENERAL: "GA", SPINAL: "SA", "COMBINED SPINAL EPIDURAL": "CSEA", "CAUDAL/EPIDURAL": "CAEA", EPIDURAL: "CAEA", LOCAL: "LA" };
/** The booking's anaesthesia type (surgery_cases ot__anaesthesia_type: GA, SA, CSEA, CAEA, BLOCK, LA) as record.anaesthesia_type. A value that is not one of them is left out. */
function mapBooking(rows, rec) {
  for (const r of rows ?? []) {
    const value = text(pick(fieldsOf(r), "ot__anaesthesia_type", "anaesthesia_type")?.value);
    const type = value ? BOOKING_TYPES[value.trim().toUpperCase()] : null;
    if (type) { rec.anaesthesia_type = type; return; }
  }
}

// ---- main -------------------------------------------------------------------------------------------------------------------
export function pullCase(folder) {
  const rec = {};
  const raw = {};
  const rows = Object.fromEntries(FORMS.map((n) => [n, loadRows(join(folder, `${n}.json`))]));
  mapPac(rows.pac, rec, raw, operationStart(rows.ot_note));
  mapOtNote(rows.ot_note, rec, raw);
  mapBooking(rows.booking, rec);
  const parts = [entriesOf(rows.progress, "progress_note", raw, "progress"), entriesOf(rows.transfers, "transfer", raw, "transfers"), entriesOf(rows.labs, "lab", raw, "labs")];
  const course = parts.flatMap((p) => p.out).sort((a, b) => new Date(a.at) - new Date(b.at));
  if (course.length) rec.course = course;
  const gone = course.filter((c) => c.kind === "discharge").map((c) => c.at).at(-1);
  if (gone) rec.discharged_at = gone;
  if (Object.keys(raw).length) rec.raw = raw;
  const unmapped = [...new Set(Object.entries(raw).flatMap(([form, o]) => (Array.isArray(o) ? o.flatMap((row) => Object.keys(row)) : Object.keys(o)).map((k) => `${form}.${k}`)))].sort();
  return { record: compact(rec), unmapped, dropped: parts.reduce((n, p) => n + p.dropped, 0), rowCounts: Object.fromEntries(FORMS.map((n) => [n, rows[n]?.length ?? null])) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const take = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args.splice(i, 2)[1] : null; };
  const out = take("--out");
  const only = take("--case");
  const [dirArg] = args;
  if (!dirArg) { console.error("usage: pull-record.mjs <metabase-dir> [--out facts.json] [--case <id>]"); process.exit(2); }
  const dir = resolve(dirArg);
  const ids = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && (!only || d.name === only)).map((d) => d.name);
  const facts = {};
  for (const id of ids) {
    const r = pullCase(join(dir, id));
    if (!Object.keys(r.record).length) { console.error(`${id}: no rows`); continue; }
    facts[id] = r.record;
    console.error(`${id}: rows ${JSON.stringify(r.rowCounts)}; fields ${Object.keys(r.record).join(",")}; course ${r.record.course?.length ?? 0}; rows without a time ${r.dropped}; unmapped codes ${r.unmapped.join(",") || "none"}`);
  }
  const body = `${JSON.stringify(facts, null, 2)}\n`;
  if (out) writeFileSync(resolve(out), body); else process.stdout.write(body);
}
