import type { CasePack } from "@/lib/case-types";
import { calm, nameCase } from "@/lib/case-history/calm";
import { recordV2 } from "@/lib/record-v2";
import type { SavedNote } from "@/lib/risk";
import { stampOf } from "@/lib/handover/facts";
import { hardSections, noteNow, notRecordedOf, type Hard } from "./hard";
import { SECTIONS, type NoteMark, type NoteState, type OpLine, type OpNote, type OpNoteStores, type OpSection, type SectionKey, type SurgeonStore } from "./types";

/**
 * The one source of the operative note: the Case history card and the chat both read this.
 * Order of sources: (1) a note signed in our Surgeon note; (2) the hospital's OT note held in the pack record, shown as the surgeon's note;
 * (3) the unsigned draft in the Surgeon note store; (4) the AI draft. `stores.forceAi` (the page option ?note=ai) takes the fourth for any case.
 * Times come from the room clock and blood loss, red cells and fluids from the Handover facts in every state: no note is a source of them.
 */

/** The Surgeon note slots of every sheet, and the section of this note each belongs to. A slot not named here is a step. */
const SLOT_SECTION: Record<string, SectionKey> = {
  procedure_performed: "procedure", pre_op_diagnosis: "procedure", indication_side: "procedure", indication_wound: "procedure", elective_emergency: "procedure", diagnosis: "procedure",
  surgeon_assistants: "team", surgeon: "team", assistant: "team", anaesthetist: "team", anaesthesia: "team", anaesthesia_airway: "team", antibiotic: "team", antibiotic_prophylaxis: "team", antibiotic_txa: "team",
  operation_times: "times",
  findings: "findings", exploration: "findings", adhesions: "findings", complications: "findings", postop_diagnosis: "findings",
  blood_loss: "blood", transfusion: "blood", blood_given: "blood",
  drain: "drains", drains: "drains", packing_drain: "drains", specimens: "drains", counts: "drains",
  close: "closure", closure: "closure", skin_closure: "closure", dressing: "closure",
  postop: "postop", postop_plan: "postop",
};
const SEED_MARK: Record<string, NoteMark> = { ot_note: "OT NOTE", heard: "HEARD", film: "FILM", monitor: "MONITOR" };

const sectionsOf = (lines: Partial<Record<SectionKey, OpLine[]>>): OpSection[] => SECTIONS.map(({ key, title }) => ({ key, title, lines: lines[key] ?? [] })).filter((section) => section.lines.length > 0);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-11T21:51:31+05:30" as "11 Nov 2026 21:51", in the clock digits the text carries. */
export function isoStamp(text: string | null | undefined): string | null {
  const found = /(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)/.exec(text ?? "");
  if (!found) return null;
  const month = MONTHS[Number(found[2]) - 1];
  return month ? `${Number(found[3])} ${month} ${found[1]} ${found[4]}:${found[5]}` : null;
}

/** The surgeon of the case: the OT note's, else the booking's team member with a name. */
export function surgeonName(pack: CasePack): string | null {
  const note = recordV2(pack).otNote?.surgeon;
  if (note) return nameCase(note);
  const member = (pack.meta.team ?? []).find((item) => /surgeon/i.test(item.role) && !/assistant/i.test(item.role) && item.name);
  return member?.name ? nameCase(member.name) : null;
}

const asLines = (text: string | null | undefined, source: NoteMark, split = false): OpLine[] => {
  const body = (text ?? "").trim();
  if (!body) return [];
  const parts = split ? body.split(/\n+|(?<=[.;])\s+(?=[A-Z0-9])/).map((part) => part.trim().replace(/[;]+$/, "")).filter(Boolean) : [body.replace(/\s*\n+\s*/g, "; ")];
  return parts.map((part) => ({ text: calm(part), source, t_ms: null }));
};

/** The lines of the hospital's OT note, by section. */
function fromRecord(pack: CasePack): Partial<Record<SectionKey, OpLine[]>> | null {
  const note = recordV2(pack).otNote;
  if (!note) return null;
  const mark: NoteMark = "OT NOTE";
  const cap = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
  const out: Partial<Record<SectionKey, OpLine[]>> = {};
  const shape = [note.side ? `${cap(note.side)} side` : "", note.position ? cap(note.position) : "", note.incision ? `Incision ${calm(note.incision).toLowerCase()}` : ""].filter(Boolean).join(", ");
  out.procedure = [...asLines(note.procedure, mark), ...(shape ? [{ text: shape, source: mark, t_ms: null } as OpLine] : [])];
  const people = [note.surgeon ? `Surgeon ${nameCase(note.surgeon)}` : "", note.assistants ? `assistants ${nameCase(note.assistants)}` : "", note.anaesthetist ? `anaesthetist ${nameCase(note.anaesthetist)}` : ""].filter(Boolean).join("; ");
  out.team = people ? [{ text: people, source: mark, t_ms: null }] : [];
  out.findings = [...asLines(note.findings, mark), ...asLines(note.complications ? `Complications: ${note.complications}` : "", mark)];
  out.steps = [...asLines(note.steps, mark, true), ...asLines(note.equipment ? `Equipment: ${note.equipment}` : "", mark), ...asLines(note.implants ? `Implants: ${note.implants}` : "", mark)];
  out.drains = [...asLines(note.drains ? `Drain: ${note.drains}` : "", mark), ...asLines(note.specimens ? `Specimens: ${note.specimens}` : "", mark)];
  const hhmm = (iso: string | null | undefined) => /T(\d\d:\d\d)/.exec(iso ?? "")?.[1];
  if (hhmm(note.from) && hhmm(note.to)) out.times = [{ text: `Operation from ${hhmm(note.from)} to ${hhmm(note.to)}`, source: mark, t_ms: null }];
  out.blood = [
    ...(note.ebl_text || note.ebl_ml !== undefined ? [{ text: `Blood loss ${note.ebl_text ? calm(note.ebl_text) : `${note.ebl_ml} mL`}`, source: mark, t_ms: null } as OpLine] : []),
    ...(typeof note.blood_given === "boolean" ? [{ text: `Blood given: ${note.blood_given ? "yes" : "no"}`, source: mark, t_ms: null } as OpLine] : []),
  ];
  out.postop = (note.post_op_orders ?? []).map((line) => ({ text: calm(line), source: mark, t_ms: null }));
  return out;
}

/** The lines of the surgeon's note in our store, by section. Blood loss and fluids are the facts' own and are left to them. */
function fromStore(store: NonNullable<SurgeonStore>): Partial<Record<SectionKey, OpLine[]>> {
  const out: Partial<Record<SectionKey, OpLine[]>> = {};
  store.lines.forEach((line, index) => {
    const key = SLOT_SECTION[line.slot] ?? "steps";
    // A slot with two conflicting values shows the one the surgeon picked.
    const pick = store.picks?.[line.slot];
    if (line.value && pick !== undefined && pick !== index) return;
    const text = (line.text ?? "").trim();
    if (!text) return;
    (out[key] ??= []).push({ text, source: line.source ? SEED_MARK[line.source] ?? "" : "", t_ms: typeof line.t_rel_ms === "number" ? line.t_rel_ms : null });
  });
  return out;
}

const hasLines = (lines: Partial<Record<SectionKey, OpLine[]>>) => Object.values(lines).some((list) => list && list.length);

export function operativeNoteFor(pack: CasePack, stores: OpNoteStores, context: { saved?: SavedNote; cvp?: boolean } = {}): OpNote {
  const store = stores.surgeon;
  const saved: SavedNote = context.saved ?? (store?.saved ? { lines: store.lines, picks: store.picks } : null);
  const hard: Hard = hardSections(pack, { saved, cvp: context.cvp });
  const recorded = fromRecord(pack);
  const kept = store && store.lines.length ? fromStore(store) : null;
  const date = stampOf(pack, noteNow(pack), true)?.replace(/ \d\d:\d\d$/, "") ?? "";

  let state: NoteState;
  let body: Partial<Record<SectionKey, OpLine[]>> = {};
  let author: string | null = null;
  let at: string | null = null;
  let origin: OpNote["origin"] = "ai";
  if (!stores.forceAi && store?.signed && kept && hasLines(kept)) {
    state = "signed";
    origin = "store";
    body = kept;
    author = surgeonName(pack);
    at = store.signedClock ? `${date} ${store.signedClock}`.trim() : null;
  } else if (!stores.forceAi && recorded && hasLines(recorded)) {
    state = "signed";
    origin = "record";
    body = recorded;
    author = surgeonName(pack) ?? "Hospital OT note";
    at = isoStamp(recordV2(pack).otNote?.source);
  } else if (!stores.forceAi && store?.saved && kept && hasLines(kept)) {
    state = "draft";
    origin = "store";
    body = kept;
    author = surgeonName(pack) ?? "the surgeon";
  } else {
    state = "ai";
  }

  const lines: Partial<Record<SectionKey, OpLine[]>> = {};
  if (state === "ai") {
    // A figure the facts take from the hospital's note is the record's figure here: this draft is not made from the note.
    for (const key of Object.keys(hard) as SectionKey[]) lines[key] = (hard[key] ?? []).map((line) => (line.source === "OT NOTE" ? { ...line, source: "RECORD" as const } : line));
    const steps = stores.ai?.steps ?? [];
    const film = steps.filter((line) => line.source === "FILM");
    if (film.length) lines.film = film;
    const room = roomLines(steps.filter((line) => line.source === "HEARD"));
    if (room.length) lines.room = room;
  } else {
    // The surgeon's note, as written: its own sections and lines, nothing of the record, the booking, the monitor or the room clock added.
    Object.assign(lines, body);
  }
  const sections = sectionsOf(lines);
  const note: OpNote = { state, origin, author, at, sections, notRecorded: [] };
  if (state === "ai") {
    note.notRecorded = notRecordedOf(lines);
    if (stores.ai) note.leftOut = stores.ai.left_out;
  }
  return note;
}

/** Room talk about the operation or the patient's state first, four lines at most, in time order. */
const ABOUT = /patient|pressure|\bbp\b|\bmap\b|bleed|blood|loss|incision|suture|stump|drill|flap|dura|craniotomy|wound|drain|stable|saturation|spo2|heart|pulse|gallbladder|adhesion|specimen|clos|count|tourniquet|cement|implant|clip|cut|dissect|ligat/i;
export function roomLines(heard: OpLine[]): OpLine[] {
  return heard.map((line, index) => ({ line, index, hit: ABOUT.test(line.text) ? 1 : 0 })).sort((a, b) => b.hit - a.hit || a.index - b.index).slice(0, 4).map((item) => item.line).sort((a, b) => (a.t_ms ?? 0) - (b.t_ms ?? 0));
}

/** The note as lines of text for the chat: "Section: line" with the state first. Marks name where each line comes from. */
export function noteAsSources(note: OpNote): { label: string; text: string }[] {
  const state = note.state === "ai" ? "AI draft, not written or signed by the surgeon" : note.state === "draft" ? `Draft by ${note.author ?? "the surgeon"}, not signed` : `Signed operative note${note.author ? ` by ${note.author}` : ""}`;
  return note.sections.map((section) => ({ label: `Operative note (${state}), ${section.title}`, text: section.lines.map((line) => line.text).join(" ") }));
}
