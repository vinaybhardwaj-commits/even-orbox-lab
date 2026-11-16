import type { CasePack } from "@/lib/case-types";
import { handoverFacts, stampOf } from "@/lib/handover/facts";
import { givenAt } from "@/lib/handover/given";
import { inputsAt, momentOf } from "@/lib/handover/asof";
import { entryKey, headOf, totalsAt, words, type Intervention, type InterventionSource } from "@/lib/handover/interventions";
import { roomClock } from "@/lib/milestones";
import { afterTheatreMs } from "@/lib/record-v2";
import { recordDrain, type SavedNote } from "@/lib/risk";
import type { NoteMark, OpLine, SectionKey } from "./types";

// The fields code fills: the same function builds them for the AI draft and for the lines every state takes from the room and the facts
// (times from the room clock, blood loss and fluids from the Handover facts). The model writes none of them.

export type HardContext = { saved?: SavedNote; cvp?: boolean };
export type Hard = Partial<Record<SectionKey, OpLine[]>>;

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

export function hardSections(pack: CasePack, context: HardContext = {}): Hard {
  const now = noteNow(pack);
  const facts = handoverFacts(pack, now, context);
  const moment = momentOf(pack, now);
  const items = roomItems(pack);
  const out: Hard = {};
  const clock = (ms: number) => roomClock(pack, ms) ?? `${Math.round(ms / 60000)} min`;

  // ---- Procedure: from the booking ----------------------------------------------------------------------------------
  const booking = (pack.meta.record as { booking?: { procedure?: string } } | null | undefined)?.booking?.procedure ?? pack.meta.procedure ?? pack.manifest.procedure;
  if (held(booking)) out.procedure = [{ text: cap(booking!.trim().replace(/\s*\n+\s*/g, "; ")), source: "BOOKING", t_ms: null }];

  // ---- Team and anaesthesia ------------------------------------------------------------------------------------------
  const team: OpLine[] = [];
  // A team line shows only with real names: roles alone carry no fact.
  const people = (pack.meta.team ?? []).filter((member) => member.name?.trim()).map((member) => `${member.role} ${member.name}`.trim());
  if (people.length) team.push({ text: `Team: ${people.join(", ")}`, source: "BOOKING", t_ms: null });
  // One line for the anaesthesia (technique or plan, airway events, airway assessment, ASA), one for the position and the lines, one for the drugs.
  const technique = items.filter((item) => item.group === "technique");
  const airway = items.filter((item) => item.group === "airway");
  const anaesthesia = [
    technique.length ? technique.map(headOf).join("; ") : facts.z2.plan ? `anaesthesia plan: ${facts.z2.plan.replace(/\s*\n+\s*/g, "; ")}` : "",
    airway.length ? `airway: ${airway.map((item) => `${words(item.entry).toLowerCase()} ${clock(item.t_rel_ms)}`).join(", ")}` : "",
    facts.z2.airway ? `airway assessment: ${facts.z2.airway}` : "",
    facts.z2.asa ?? "",
  ].filter(Boolean);
  if (anaesthesia.length) team.push({ text: cap(anaesthesia.join("; ")), source: technique.length || airway.length ? markOf([...technique, ...airway]) : "RECORD", t_ms: null });
  const totals = totalsAt(items, now);
  const lineItems = items.filter((item) => item.group === "line" && /\bin\b|\bnew iv\b/.test(entryKey(item.entry)));
  const placed = [totals.position ? `Position ${words(totals.position).toLowerCase()}` : "", ...(facts.z4?.lines ?? [])].filter(Boolean);
  if (placed.length) team.push({ text: placed.join("; "), source: totals.position || lineItems.length ? "RECORD" : "MONITOR", t_ms: null });
  const drugs = items.filter((item) => item.group === "drug" && item.name);
  if (drugs.length) team.push({ text: `Drugs: ${drugs.map((item) => `${item.name} ${item.dose !== undefined ? `${item.dose}${item.unit ? ` ${item.unit}` : ""} ` : ""}${clock(item.t_rel_ms)}`).join("; ")}`.replace(/\s+/g, " "), source: markOf(drugs), t_ms: null });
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

  // ---- Blood loss and fluids: the Handover facts, one source ---------------------------------------------------------
  const blood: OpLine[] = [];
  const { inputs } = inputsAt(pack, now, { saved: moment.ended ? context.saved : null, cvp: context.cvp });
  const eblMark: NoteMark = inputs.ebl ? (inputs.ebl.source === "ot_note" || inputs.ebl.source === "surgeon_note" ? "OT NOTE" : inputs.ebl.source === "heard" ? "HEARD" : "RECORD") : "RECORD";
  const rows = givenAt(pack, facts, now).rows;
  const groupMark = (group: string) => { const mine = items.filter((item) => item.group === group); return mine.length ? markOf(mine) : "RECORD"; };
  for (const row of rows) {
    const mark: NoteMark = row.id === "blood-loss" ? eblMark : row.id === "blood" ? (pack.meta.record?.rbc_units != null && moment.ended ? "OT NOTE" : "HEARD") : row.id === "crystalloid" || row.id === "colloid" ? groupMark("fluid") : row.id === "urine" ? groupMark("loss") : row.id === "vasopressor" ? groupMark("drug") : row.id === "plasma" || row.id === "platelets" ? groupMark("blood") : "RECORD";
    blood.push({ text: `${row.label} ${row.value}`, source: mark, t_ms: null });
  }
  if (blood.length) out.blood = blood;

  // ---- Drains: the pack's own drain line ----------------------------------------------------------------------------
  const drain = recordDrain(pack) ?? held(pack.meta.drain);
  if (drain) out.drains = [{ text: `Drain: ${drain}`, source: "RECORD", t_ms: null }];
  return out;
}

/** The sheet items of the AI draft that nothing gave. Specimen and counts have no source in a pack. `lines` are the sections as drawn. */
export function notRecordedOf(sections: Partial<Record<SectionKey, OpLine[]>>): string[] {
  const none: string[] = [];
  if (!sections.team?.some((line) => line.source === "BOOKING")) none.push("team");
  if (!sections.findings?.length) none.push("findings");
  if (!sections.film?.length) none.push("operative steps");
  if (!sections.drains?.length) none.push("drains");
  none.push("specimen", "counts");
  if (!sections.closure?.length) none.push("closure");
  if (!sections.postop?.length) none.push("post-operative orders");
  return none;
}
