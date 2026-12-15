import type { CasePack } from "@/lib/case-types";
import { handoverFacts, stampOf } from "@/lib/handover/facts";
import { givenAt } from "@/lib/handover/given";
import { inputsAt, momentOf } from "@/lib/handover/asof";
import { entryKey, headOf, totalsAt, words, type Intervention, type InterventionSource } from "@/lib/handover/interventions";
import { roomClock } from "@/lib/milestones";
import { afterTheatreMs } from "@/lib/record-v2";
import { recordDrain, recordRbc, type SavedNote } from "@/lib/risk";
import { recordV2 } from "@/lib/record-v2";
import { metaWithoutGeneratedPac } from "@/lib/pac";
import { tidyCase } from "./normalise";
import { NOT_AN_OPERATION } from "./sections";
import type { NoteMark, OpLine, SectionKey } from "./types";

// The fields code fills: the same function builds them for the AI draft and for the lines every state takes from the room and the facts
// (times from the room clock, blood loss and fluids from the Handover facts). The model writes none of them.

export type HardContext = { saved?: SavedNote; cvp?: boolean };
export type Hard = Partial<Record<SectionKey, OpLine[]>>;

/** The antibiotics the note names from the interventions file. */
const ANTIBIOTIC = /\b(?:cefuroxime|cefazolin|ceftriaxone|amoxicillin[- ]?clavulanate|co-?amoxiclav|metronidazole|gentamicin|vancomycin|clindamycin|piperacillin|meropenem)\b/i;
const NONE = /^(?:not in this (?:pack|record)|none in pack|nil|none|-|—)\.?$/i;
const held = (value: string | null | undefined) => (value && !NONE.test(value.trim()) ? value.trim() : null);
const SOURCE_MARK: Record<InterventionSource, NoteMark> = { log: "RECORD", chart: "RECORD", record: "RECORD", heard: "HEARD" };
/** One mark for a set of items: the source they all share, else the record. */
const markOf = (items: Intervention[]): NoteMark => {
  const marks = new Set(items.map((item) => SOURCE_MARK[item.source]));
  return marks.size === 1 ? [...marks][0] : "RECORD";
};
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The items of the interventions file that are the room's: the hospital record's own items (the OT note figures) are never a source of the draft. */
export const roomItems = (pack: CasePack): Intervention[] => (pack.interventions ?? []).filter((item) => item.source !== "record");

/** The case time (ms) the note is read at: the end of the record, after theatre. */
export const noteNow = (pack: CasePack): number => afterTheatreMs(pack);

/** The pack without what the hospital's OT note gave it: the note, its raw text, the record fields whose source is the note, the pack's own blood loss and drain when a note exists, the seed lines taken from it. The facts functions then fall to the next source they hold. */
export function withoutNote(pack: CasePack): CasePack {
  const record = pack.meta.record ?? null;
  const hasNote = Boolean(record?.ot_note && Object.keys(record.ot_note).length) || Boolean((record?.raw as { ot_note?: unknown } | null | undefined)?.ot_note);
  if (!record || !hasNote) return pack;
  const fromNote = (source: string | null | undefined) => /ot note/i.test(source ?? "");
  const next = { ...record } as Record<string, unknown>;
  delete next.ot_note;
  if (record.raw) { const raw = { ...record.raw }; delete raw.ot_note; next.raw = raw; }
  if (fromNote(record.ebl_source)) { delete next.ebl_ml; delete next.ebl_source; }
  if (fromNote(record.rbc_source)) { delete next.rbc_units; delete next.rbc_source; }
  if (fromNote(record.drain_source)) { delete next.drain; delete next.drain_source; }
  const meta = { ...pack.meta, record: next, ebl: undefined, drain: undefined } as unknown as CasePack["meta"];
  const noteSeed = pack.noteSeed ? { ...pack.noteSeed, items: pack.noteSeed.items.filter((item) => item.source !== "ot_note") } : pack.noteSeed;
  return { ...pack, meta, noteSeed };
}

/** The rows of the Handover given-column that are blood loss or blood given. */
const BLOOD_ROWS = new Set(["blood-loss", "blood", "plasma", "platelets"]);

export function hardSections(full: CasePack, context: HardContext = {}): Hard {
  // A PAC field made for the pack (generated) never reaches the note or its AI draft: they read the pack as the hospital record alone made it.
  const pack = withoutNote({ ...full, meta: metaWithoutGeneratedPac(full.meta) });
  const now = noteNow(pack);
  // The AI draft reads no note of ours: not even a draft.
  const facts = handoverFacts(pack, now, { ...context, saved: null });
  const moment = momentOf(pack, now);
  const items = roomItems(pack);
  const out: Hard = {};
  const clock = (ms: number) => roomClock(pack, ms) ?? `${Math.round(ms / 60000)} min`;
  const eventRefs = (item: Intervention) => pack.events.filter((event) => Math.abs(event.t_start - item.t_rel_ms) <= 30000 && (item.name ? event.label.toLowerCase().includes(item.name.toLowerCase()) : event.kind === "anaesthesia")).map((event) => `ev-${event.id}`);
  const pac = recordV2(pack).pac;

  // ---- Procedure: from the booking, when it names an operation --------------------------------------------------------
  const booking = (pack.meta.record as { booking?: { procedure?: string } } | null | undefined)?.booking?.procedure ?? pack.meta.procedure ?? pack.manifest.procedure;
  if (held(booking) && !NOT_AN_OPERATION.test(booking!)) out.procedure = [{ text: cap(booking!.trim().replace(/\s*\n+\s*/g, "; ")), source: "BOOKING", t_ms: null, refs: ["operation", "operation-name"] }];

  // ---- Team and anaesthesia: one line, one source ---------------------------------------------------------------------
  const team: OpLine[] = [];
  const people = (pack.meta.team ?? []).filter((member) => member.name?.trim()).map((member) => `${member.role} ${member.name}`.trim());
  if (people.length) team.push({ text: `Team: ${people.join(", ")}`, source: "BOOKING", t_ms: null });
  for (const item of items.filter((entry) => entry.group === "technique")) team.push({ text: headOf(item), source: SOURCE_MARK[item.source], t_ms: item.t_rel_ms, refs: eventRefs(item) });
  // The PAC is hospital text: tidied for case and spacing, words unchanged.
  const pacParts = [pac?.anaesthesia_plan ? `anaesthesia plan: ${tidyCase(pac.anaesthesia_plan.replace(/\s*\n+\s*/g, "; "))}` : "", pac?.airway ? `airway assessment: ${tidyCase(pac.airway)}` : "", pac?.asa != null ? `ASA ${pac.asa}` : ""].filter(Boolean);
  if (pacParts.length) team.push({ text: cap(pacParts.join("; ")), source: "PAC", t_ms: null, refs: ["pac-main", "pac-airway"] });
  else if (facts.z2.asa) team.push({ text: facts.z2.asa, source: "RECORD", t_ms: null, refs: ["pac-main"] });
  // An airway event said in the room as "oxygen by mask" is speech to the patient or a request: it is not drawn.
  for (const item of items.filter((entry) => entry.group === "airway" && !(entry.source === "heard" && /oxygen by mask/.test(entryKey(entry.entry))))) team.push({ text: words(item.entry), source: SOURCE_MARK[item.source], t_ms: item.t_rel_ms, refs: eventRefs(item) });
  const totals = totalsAt(items, now);
  if (totals.position) team.push({ text: `Position ${words(totals.position).toLowerCase()}`, source: "RECORD", t_ms: null });
  const lineItems = items.filter((item) => item.group === "line" && /\bin\b|\bnew iv\b/.test(entryKey(item.entry)));
  if (facts.z4?.lines.length) team.push({ text: facts.z4.lines.join("; "), source: lineItems.length ? "RECORD" : "MONITOR", t_ms: null, refs: ["lines"] });
  // "Drugs" holds logged or record items only. A drug whose only source is room speech is a report: a room line (see heardDrugLines).
  const drugs = items.filter((item) => item.group === "drug" && item.name && item.source !== "heard");
  for (const mark of ["RECORD"] as NoteMark[]) {
    const mine = drugs.filter((item) => SOURCE_MARK[item.source] === mark);
    if (mine.length) team.push({ text: `Drugs: ${mine.map((item) => `${item.name} ${item.dose !== undefined ? `${item.dose}${item.unit ? ` ${item.unit}` : ""} ` : ""}${clock(item.t_rel_ms)}`).join("; ")}`.replace(/\s+/g, " "), source: mark, t_ms: null, refs: mine.flatMap(eventRefs) });
  }
  if (team.length) out.team = team;

  // ---- Times: the room clock ---------------------------------------------------------------------------------------
  const times: OpLine[] = [];
  const day = (ms: number) => stampOf(pack, ms, true)?.replace(/ \d\d:\d\d$/, "") ?? "";
  if (moment.on !== null) {
    times.push({ text: `Patient on the table, ${day(moment.on)}`, source: "ROOM CLOCK", t_ms: moment.on });
    times.push({ text: `Patient left theatre${moment.left > moment.on ? `, ${Math.round((moment.left - moment.on) / 60000)} min on the table` : ""}`, source: "ROOM CLOCK", t_ms: moment.left });
  } else if (pack.physio.length) {
    const first = pack.physio[0].t;
    const last = pack.physio[pack.physio.length - 1].t;
    times.push({ text: `Monitor on from ${clock(first)} to ${clock(last)}, ${day(first)}`, source: "MONITOR", t_ms: first });
  }
  if (times.length) out.times = times;

  // ---- Pre-operative diagnosis: the PAC's ---------------------------------------------------------------------------
  if (held(pac?.diagnosis)) out.preop_dx = [{ text: cap(tidyCase(pac!.diagnosis!.replace(/\s*\n+\s*/g, "; "))), source: "PAC", t_ms: null, refs: ["pac-main"] }];

  // ---- Antibiotic: an intra-op drug of the interventions file whose name is on the antibiotic list, with its dose and time ----
  const antibiotics = drugs.filter((item) => ANTIBIOTIC.test(item.name!));
  const prophylaxis: OpLine[] = antibiotics.map((item) => ({ text: `${cap(item.name!)} ${item.dose !== undefined ? `${item.dose}${item.unit ? ` ${item.unit}` : ""} ` : ""}at ${clock(item.t_rel_ms)}`.replace(/\s+/g, " "), source: SOURCE_MARK[item.source], t_ms: item.t_rel_ms, refs: eventRefs(item) }));
  // The booking's medicines (meta.medications) also hold the antibiotic of the case: an entry on the antibiotic list with a dose ("Cefuroxime 1.5 g IV at 07:10"), as the record has it.
  const given = new Set(prophylaxis.map((line) => ANTIBIOTIC.exec(line.text)?.[0].toLowerCase()));
  for (const entry of pack.meta.medications ?? []) {
    const name = ANTIBIOTIC.exec(entry)?.[0].toLowerCase();
    if (!name || given.has(name) || !/\d\s*(?:mg|mcg|gm|g|ml|units?)\b/i.test(entry)) continue;
    given.add(name);
    prophylaxis.push({ text: cap(tidyCase(entry.replace(/\s+/g, " ").trim())), source: "RECORD", t_ms: null });
  }
  if (prophylaxis.length) out.prophylaxis = prophylaxis;

  // ---- Blood loss and blood given: the Handover facts without the hospital note; each line carries the true source -------
  const blood: OpLine[] = [];
  const { inputs } = inputsAt(pack, now, { saved: null, cvp: context.cvp });
  const before = inputsAt(full, now, { saved: null, cvp: context.cvp }).inputs;
  // A figure still marked as the note's after withoutNote is the pack's own (a case with no hospital note: its blood loss is a record figure).
  const eblMark: NoteMark | null = inputs.ebl ? ({ heard: "HEARD", pac: "PAC", anaesthesia: "RECORD", fill: "RECORD", ot_note: "RECORD" } as Record<string, NoteMark>)[inputs.ebl.source] ?? null : null;
  const rbc = recordRbc(pack);
  const groupMark = (group: string) => { const mine = items.filter((item) => item.group === group); return mine.length ? markOf(mine) : "RECORD"; };
  for (const row of givenAt(pack, facts, now).rows) {
    // Fluids, urine and vasopressors are not lines of the operative note (v2): only blood loss and blood given stay in this section.
    if (!BLOOD_ROWS.has(row.id)) continue;
    if (row.id === "blood-loss") { if (eblMark) blood.push({ text: `${row.label} ${row.value}`, source: eblMark, t_ms: null, refs: before.ebl?.source === inputs.ebl?.source ? ["ebl"] : [] }); continue; }
    const mark: NoteMark = row.id === "blood" ? (rbc ? "PAC" : "HEARD") : groupMark("blood");
    blood.push({ text: `${row.label} ${row.value}`, source: mark, t_ms: null, refs: row.id === "blood" && !recordRbc(full) === !rbc ? ["rbc"] : [] });
  }
  if (blood.length) out.blood = blood;

  // ---- Drains: the pack's own drain line, never the note's ---------------------------------------------------------
  const drain = recordDrain(pack) ?? held(pack.meta.drain);
  if (drain) out.drains = [{ text: `Drain: ${drain}`, source: "RECORD", t_ms: null, refs: recordDrain(full) === recordDrain(pack) ? ["drain"] : [] }];
  return out;
}

/** Drugs heard in the room as room lines: "Report: fentanyl 100", the time of the speech, the words as said, a unit only if said. They come first in the choice of room lines. */
export function heardDrugLines(full: CasePack): OpLine[] {
  const pack = withoutNote(full);
  return roomItems(pack).filter((item) => item.group === "drug" && item.name && item.source === "heard").flatMap((item) => {
    const spoken = pack.transcript?.find((line) => line.id === item.ref);
    const at = spoken ? spoken.t_rel_ms : item.t_rel_ms;
    const dose = item.dose !== undefined ? ` ${item.dose}${item.unit ? ` ${item.unit}` : ""}` : "";
    return [{ text: `Report: ${item.name}${dose}`, source: "HEARD" as const, t_ms: at, refs: ["drug"] }];
  });
}
