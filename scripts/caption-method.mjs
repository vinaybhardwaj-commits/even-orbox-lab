// The film-narration method (Sep 2026 PRDs): prompts, request builder, pack facts, time and claim handling.
// R-b: no note of any kind is read here. loadPackFacts() takes fields from an explicit allow-list only,
// and buildRequest() has no note parameter.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MAX_CUE_WORDS = 12; // target
export const MAX_CUE_SECONDS = 8;
export const TRIM_ABOVE_WORDS = 14; // a line over this is cut to MAX_CUE_WORDS

export const SYSTEM_A2 = [
  "You are the film narrator for Even OR Box.",
  "You see still frames from a silent operating-theatre film, in time order. Each frame is labelled with its second inside this window (the first frame is second 0).",
  "A booking stub (procedure, site, case id) comes first, then a short patient-history block. Both are background. The picture is the evidence.",
  "Rules:",
  "- Stay visually honest. Describe only what is visible. If you are unsure, say it is uncertain. Never invent.",
  "- If the stub and the picture differ, prefer the picture and flag the mismatch in stub_mismatch. An unusual method inside the booked operation is not a different operation: do not flag it.",
  "- The patient-history block is never a thing you saw. Do not write a diagnosis, past operation or comorbidity into a cue unless the picture shows it.",
  "- Never write that a person said something. No staff names. No patient identifiers.",
  "- Never state a critical view of safety unless both required structures and the window between them are plainly visible.",
  "- Name the instrument, the tissue and the action. Name no cavity or organ the frames do not show.",
  "- Caption form: 10 to 12 words per cue (count them; never fewer than 9), present tense, plain words, one cue every 3 to 8 seconds while a picture shows. For a black, covered or out-of-body picture write no cue for it.",
  "- Times are window seconds (first frame = 0). A cue starts at or after the end of the one before.",
  'Reply with JSON only: {"stub_mismatch":null,"cues":[{"t_start_s":0,"t_end_s":5,"text":"..."}]}. stub_mismatch is null or one short sentence.',
].join("\n");

export const SYSTEM_A3 = [
  "You are the film narrator for Even OR Box.",
  "You see still frames from a silent operating-theatre film, in time order, each labelled with its second inside this window (first frame = second 0).",
  "A booking stub and a short patient-history block come first. They are background only; the picture is the evidence. If they differ from the picture, prefer the picture and say so under Uncertain.",
  "Honesty rules: describe only what is visible; if unsure, say uncertain; never invent; never write that a person said something; never invent the critical view of safety; no staff names, no patient identifiers. The history block is never something you saw.",
  "Write these sections, in this order, with these exact headings:",
  "Timed beats",
  "- one line each, form `mm:ss text` (window time, first frame = 00:00), in time order",
  "Instruments",
  "Anatomy",
  "Steps",
  "Uncertain",
  'Under Uncertain write "none" if nothing is uncertain.',
].join("\n");

// ---- pack facts: allow-list only -------------------------------------------------------------
const clean = (v) => (typeof v === "string" ? v.trim() : null);
const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : []);

/** Reads meta.json and manifest.json of a pack and keeps only the booked operation and the pre-operative facts.
 *  Allowed: procedure, patient age and sex, ASA, record.pac.* (pre-anaesthetic check), case id.
 *  Nothing else is copied: not record.ot_note, not EBL, not the post-op course, not derived/*, not any "note" field. */
export function loadPackFacts(packDir) {
  const meta = JSON.parse(readFileSync(join(packDir, "meta.json"), "utf8"));
  const manifestFile = join(packDir, "manifest.json");
  const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : {};
  const pac = meta?.record?.pac ?? {};
  const asa = pac.asa ?? meta?.fill?.asa ?? (typeof meta.asa === "string" ? meta.asa.replace(/\D+/g, "") || null : meta.asa);
  const b = pac.baseline ?? {};
  return {
    caseId: clean(manifest.case_id) ?? packDir.split("/").filter(Boolean).pop(),
    procedure: clean(meta.procedure),
    site: null, // the packs carry no separate site field
    patient: clean(meta.patient), // e.g. "34 M"
    asa: asa == null ? null : String(asa),
    anaesthesiaPlan: clean(pac.anaesthesia_plan),
    comorbidities: list(pac.comorbidities),
    medications: list(pac.medications),
    allergies: list(pac.allergies),
    airway: clean(pac.airway),
    baseline: Object.keys(b).length ? b : null,
    fasting: clean(pac.fasting),
    investigations: list(pac.investigations),
    // not in any pack today: diagnosis, past operations. Kept as explicit nulls so the gap is visible in the request.
    diagnosis: null,
    pastOperations: [],
  };
}

export function stubText(f, override) {
  const proc = override ?? f.procedure ?? "not given";
  return `Booking stub: procedure: ${proc}; site: ${f.site ?? "not given"}; case id: ${f.caseId}.`;
}

export function historyText(f) {
  const bits = [];
  if (f.patient) {
    const m = /^(\d+)\s*([MF])\b/i.exec(f.patient);
    bits.push(m ? `Age ${m[1]}, sex ${m[2].toUpperCase() === "M" ? "male" : "female"}.` : `Patient: ${f.patient}.`);
  }
  if (f.asa) bits.push(`ASA ${String(f.asa).replace(/^ASA\s*/i, "")}.`);
  bits.push(f.diagnosis ? `Diagnosis: ${f.diagnosis}.` : "Diagnosis: not given.");
  bits.push(f.comorbidities.length ? `Comorbidities: ${f.comorbidities.join("; ")}.` : "Comorbidities: none recorded.");
  bits.push(f.pastOperations.length ? `Past operations: ${f.pastOperations.join("; ")}.` : "Past operations: none recorded.");
  if (f.medications.length) bits.push(`Medicines: ${f.medications.join("; ")}.`);
  if (f.allergies.length) bits.push(`Allergies: ${f.allergies.join("; ")}.`);
  if (f.anaesthesiaPlan) bits.push(`Anaesthesia plan: ${f.anaesthesiaPlan}.`);
  if (f.airway) bits.push(`Airway: ${f.airway}.`);
  if (f.baseline) bits.push(`Baseline: ${Object.entries(f.baseline).map(([k, v]) => `${k} ${v}`).join(", ")}.`);
  if (f.fasting) bits.push(`Fasting: ${f.fasting}.`);
  if (f.investigations.length) bits.push(`Pre-operative investigations: ${f.investigations.join("; ")}.`);
  return `Patient history (pre-operative, background only, not seen on film): ${bits.join(" ")}`;
}

// ---- round 2 variants (each is one change to the A2 system prompt or to the call flow) ----------------
const RHYTHM_LINE = "- Caption form: 10 to 12 words per cue (count them; never fewer than 9), present tense, plain words, one cue every 3 to 8 seconds while a picture shows. For a black, covered or out-of-body picture write no cue for it.";
const V2_LINE = "- Write a cue only when the picture changes: a new tool, a new action, new tissue, or a change of camera state. There is no fixed rhythm. Say nothing rather than guess. A gap of up to 20 seconds between cues is fine. 10 to 12 words per cue (count them; never fewer than 9), present tense, plain words.";
const V3_LINES = [
  "- Name a tool only by what you see: rod, grasper with jaws, hook, tube, needle with thread, suction tube. Write clip, clip applier, scissors or cautery only when that tool's working end is visible in a frame of the cue's seconds. If it is not visible, name it by its look instead.",
];
const X1_LINES = [
  "- Camera state matters. When the picture is blurred, or shows the port or the outside of the body, write a cue that says so (for example: Camera is outside the body; the view is blurred). Do not describe tissue in those seconds.",
];
export function systemFor(pass, variant = {}) {
  if (pass === "claims") return SYSTEM_A3;
  let lines = SYSTEM_A2.split("\n");
  const i = lines.indexOf(RHYTHM_LINE);
  if (i < 0) throw new Error("rhythm line not found in SYSTEM_A2");
  if (variant.v2) lines[i] = V2_LINE;
  const extra = [...(variant.v3 ? V3_LINES : []), ...(variant.x1 ? X1_LINES : [])];
  if (extra.length) lines.splice(i + 1, 0, ...extra);
  return lines.join("\n");
}

// V1 stage 1: list only what is visible; stage 2 writes cues from that list.
export const SYSTEM_V1_LIST = [
  "You are the film narrator for Even OR Box. You see still frames from a silent operating-theatre film, in time order, each labelled with its second in this window (first frame = 0).",
  "Step 1 of 2: list only what is visible, per group of about 5 seconds. Do not write captions. Do not name a tool by its purpose; name it by its look (rod, grasper with jaws, hook, tube, needle with thread, suction tube, scissors with two blades) and say so when you cannot tell.",
  "For each group give: tools by their look; tissue by colour and surface; camera state, exactly one of: inside the body, outside the body, blurred; and what changed since the group before.",
  "If a tool's working end is not visible, say 'working end not visible'. Never invent. Never write that a person said something. No staff names, no patient identifiers.",
  'Reply with JSON only: {"groups":[{"t_start_s":0,"t_end_s":5,"tools":["..."],"tissue":"...","camera":"inside the body","changed":"..."}]}',
].join("\n");

const V1D_LINE = "A long flexible tube (white or clear) that is brought in through the side, placed, or left in place is a tube: say tube, and say whether it is being brought in, placed, or left in. Do not call it a hook or a needle with thread unless a hook-shaped metal end or a needle with thread is plainly visible.";
export function buildListRequest({ facts, frames, windowSeconds, partLabel, variant = {} }) {
  const content = [{ text: `${partLabel ? partLabel + " " : ""}This window is ${windowSeconds.toFixed(0)} seconds long. ${frames.length} frames follow, each labelled with its window second.` }];
  for (const f of frames) { content.push({ text: `Second ${f.t}:` }); content.push({ image_b64: f.b64, format: "jpeg" }); }
  content.push({ text: "Write the list now. JSON only." });
  return { system: variant.v1d ? SYSTEM_V1_LIST + "\n" + V1D_LINE : SYSTEM_V1_LIST, content };
}
/** V1 stage 2: text only. The list (not the frames) is the evidence. */
export function buildCuesFromListRequest({ facts, list, windowSeconds, stubOverride, withHistory = true, variant = {} }) {
  const content = [{ text: stubText(facts, stubOverride) }];
  if (withHistory) content.push({ text: historyText(facts) });
  content.push({ text: `This window is ${windowSeconds.toFixed(0)} seconds long. Below is the list of what was visible, per group of seconds. Write the cues only from this list. Name nothing that is not in the list. If a tool's working end is not listed as visible, name the tool by its look.\n${JSON.stringify(list)}\nWrite the cues now. JSON only.` });
  return { system: systemFor("captions", variant), content };
}

// V8: the September A3 prompt, word for word (run_prompt_iterate.py, PROMPT_A3), sent on frames.
export const SEPT_A3 = `You are reviewing a short de-identified surgical field-of-view video clip (silent; no useful audio).

Produce a STRUCTURED narration with these sections (plain text headings, not JSON):

## Timed beats
List chronological beats with clip-relative timestamps (mm:ss) when helpful.

## Instruments
Visible instruments only.

## Anatomy
Visible anatomy only.

## Steps
Procedural steps as they appear.

## Uncertain
Explicit bullet list of anything you are unsure about. If nothing uncertain, write "none".

Rules:
- Visual honesty only; no OT note conditioning
- No staff names or patient identifiers
- Do not invent; put guesses under Uncertain
`;
export function buildSeptA3Request({ frames }) {
  const content = [{ text: SEPT_A3 }];
  for (const f of frames) { content.push({ text: `Second ${f.t}:` }); content.push({ image_b64: f.b64, format: "jpeg" }); }
  return { system: "", content };
}

/** The one place a model request is built. Inputs: facts (from loadPackFacts), a pass ("captions" or "claims"),
 *  a window of frames [{t, b64}] with window-local seconds. There is no note parameter. Returns neutral blocks. */
export function buildRequest({ facts, pass, frames, windowSeconds, partLabel, stubOverride, withHistory = true, variant = {} }) {
  const system = systemFor(pass, variant);
  const content = [{ text: stubText(facts, stubOverride) }];
  if (withHistory) content.push({ text: historyText(facts) });
  content.push({ text: `${partLabel ? partLabel + " " : ""}This window is ${windowSeconds.toFixed(0)} seconds long. ${frames.length} frames follow, each labelled with its window second.` });
  for (const f of frames) {
    content.push({ text: `Second ${f.t}:` });
    content.push({ image_b64: f.b64, format: "jpeg" });
  }
  content.push({ text: pass === "claims" ? "Write the sections now." : "Write the cues now. JSON only." });
  return { system, content };
}

// ---- reading replies ---------------------------------------------------------------------------
export function parseJson(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

const wc = (s) => s.trim().split(/\s+/).filter(Boolean).length;
export function trimLine(text) {
  const t = String(text).replace(/\s+/g, " ").trim();
  const w = t.split(" ");
  return w.length > TRIM_ABOVE_WORDS ? w.slice(0, MAX_CUE_WORDS).join(" ").replace(/[,;:]$/, "") : t;
}

/** Window-local cues -> film time. Shift by windowStart, clamp to [windowStart, windowEnd], drop what falls outside,
 *  keep order and no overlap, trim long lines. Returns {cues, dropped}. */
export function shiftAndClamp(rawCues, windowStart, windowEnd) {
  const out = [];
  let dropped = 0;
  const rows = (Array.isArray(rawCues) ? rawCues : [])
    .map((c) => ({ s: Number(c?.t_start_s), e: Number(c?.t_end_s), text: trimLine(c?.text ?? "") }))
    .filter((c) => Number.isFinite(c.s) && Number.isFinite(c.e) && c.text)
    .sort((a, b) => a.s - b.s);
  let prevEnd = windowStart;
  for (const c of rows) {
    let s = Math.max(windowStart, Math.min(windowEnd, c.s + windowStart));
    let e = Math.max(windowStart, Math.min(windowEnd, c.e + windowStart));
    if (s < prevEnd) s = prevEnd;
    if (e - s > MAX_CUE_SECONDS) e = s + MAX_CUE_SECONDS; // method: one cue every 3 to 8 s
    if (e - s < 1) { dropped++; continue; }
    out.push({ t_start_s: round1(s), t_end_s: round1(e), text: c.text });
    prevEnd = e;
  }
  return { cues: out, dropped };
}
export const round1 = (n) => Math.round(n * 10) / 10;

/** A3 reply -> {sections, beats:[{s,e,text}]} in window seconds. */
export function parseSections(text) {
  const heads = ["Timed beats", "Instruments", "Anatomy", "Steps", "Uncertain"];
  const sections = {};
  let cur = null;
  for (const line of String(text).split("\n")) {
    const h = heads.find((x) => new RegExp(`^\\W*${x}\\W*$`, "i").test(line.trim()));
    if (h) { cur = h; sections[cur] = []; continue; }
    if (cur && line.trim()) sections[cur].push(line.trim().replace(/^[-*•]\s*/, ""));
  }
  const raw = [];
  for (const l0 of sections["Timed beats"] ?? []) {
    const l = l0.replace(/[*_`]/g, "").trim();
    const m = l.match(/^(\d{1,2}):(\d{2})(?:\s*[-–]\s*(\d{1,2}):(\d{2}))?\s*[-–:]?\s*(.+)$/);
    if (m) raw.push({ s: +m[1] * 60 + +m[2], e: m[3] != null ? +m[3] * 60 + +m[4] : null, text: m[5].trim() });
  }
  raw.sort((a, b) => a.s - b.s);
  const beats = raw.map((b, i) => ({ s: b.s, e: b.e ?? (raw[i + 1] ? raw[i + 1].s : b.s + 8), text: b.text }));
  return { sections, beats };
}

/** Beats (window seconds) -> claims per the contract, in film time (t_rel = seconds from the start of the film file). */
export function beatsToClaims(beats, windowStart, windowEnd, idPrefix, startIndex) {
  const claims = [];
  let n = startIndex;
  for (const b of beats) {
    const s = Math.max(windowStart, Math.min(windowEnd, b.s + windowStart));
    const e = Math.max(s, Math.min(windowEnd, b.e + windowStart));
    if (b.s + windowStart > windowEnd) continue;
    claims.push({ claim_id: `${idPrefix}-c${String(++n).padStart(3, "0")}`, t_rel_start_s: round1(s), t_rel_end_s: round1(e), text: b.text, source: "qwen_caption", peska: null });
  }
  return claims;
}
