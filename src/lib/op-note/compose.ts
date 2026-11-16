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

/** The fields of the hospital's OT note form, in the form's order, with the form's own labels. */
const FORM: { key: string; label: string }[] = [
  { key: "procedure", label: "Procedure" }, { key: "surgeon", label: "Surgeon" }, { key: "assistants", label: "Assistants" }, { key: "anaesthetist", label: "Anaesthetist" },
  { key: "from", label: "OT time from" }, { key: "to", label: "OT time to" }, { key: "position", label: "Position" }, { key: "side", label: "Side" }, { key: "incision", label: "Incision" },
  { key: "equipment", label: "Equipment" }, { key: "findings", label: "Findings" }, { key: "steps", label: "Steps" }, { key: "ebl", label: "Blood loss" }, { key: "blood_given", label: "Blood given" },
  { key: "drains", label: "Drains" }, { key: "specimens", label: "Specimens" }, { key: "implants", label: "Implants" }, { key: "complications", label: "Complications" }, { key: "post_op_orders", label: "Post-operative orders" },
];

/** The hospital's OT note as written: its raw text line by line, else its fields in the form's order, each value as it stands. */
function fromRecord(pack: CasePack, rawNote: string | null | undefined): OpSection[] | null {
  const mark: NoteMark = "OT NOTE";
  const raw = rawNote && rawNote.trim() ? rawNote : null;
  if (raw) {
    const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((text) => ({ text, source: mark, t_ms: null }) as OpLine);
    return lines.length ? [{ key: "note", title: "", lines }] : null;
  }
  const note = recordV2(pack).otNote as Record<string, unknown> | null;
  if (!note) return null;
  const out: OpSection[] = [];
  for (const { key, label } of FORM) {
    const value = key === "ebl" ? (note.ebl_text ?? note.ebl_ml) : key === "blood_given" ? (typeof note.blood_given === "boolean" ? (note.blood_given ? "Yes" : "No") : undefined) : note[key];
    // The two times are ISO stamps in the record; the screen never shows an ISO stamp, so they read "11 Nov 2026 18:15" (the same minute, the same clock digits).
    const parts = Array.isArray(value) ? value.map(String) : value === undefined || value === null ? [] : (key === "from" || key === "to" ? [isoStamp(String(value)) ?? String(value)] : String(value).split(/\r?\n/));
    const lines = parts.map((part) => part.trim()).filter(Boolean).map((text) => ({ text, source: mark, t_ms: null }) as OpLine);
    if (lines.length) out.push({ key: key === "post_op_orders" ? "postop" : "form", title: label, lines });
  }
  return out.length ? out : null;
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
const FINAL_AT = /(\d{1,2} [A-Z][a-z]{2} \d{4} \d\d:\d\d)/;

export function operativeNoteFor(pack: CasePack, stores: OpNoteStores, context: { saved?: SavedNote; cvp?: boolean } = {}): OpNote {
  const store = stores.surgeon;
  const saved: SavedNote = context.saved ?? (store?.saved ? { lines: store.lines, picks: store.picks } : null);
  const recorded = stores.forceAi ? null : fromRecord(pack, stores.rawNote);
  const kept = store && store.lines.length ? fromStore(store) : null;
  const date = stampOf(pack, noteNow(pack), true)?.replace(/ \d\d:\d\d$/, "") ?? "";

  // Ranking: our signed note, the hospital's note, our unsigned draft, the AI draft.
  if (!stores.forceAi && store?.signed && kept && hasLines(kept)) {
    const author = surgeonName(pack);
    const at = store.signedClock ? `${date} ${store.signedClock}`.trim() : null;
    return { state: "signed", origin: "store", author, at, stateLine: ["Signed", author, at].filter(Boolean).join(" · "), sections: sectionsOf(kept), notRecorded: [] };
  }
  if (recorded) {
    const note = recordV2(pack).otNote;
    const signer = note?.surgeon ? nameCase(note.surgeon) : null;
    const at = isoStamp(note?.source) ?? FINAL_AT.exec(note?.source ?? "")?.[1] ?? null;
    const final = /\bfinal\b/i.test(note?.source ?? "") && at !== null;
    const stateLine = signer ? ["Signed", signer, at].filter(Boolean).join(" · ") : final ? `Signed · Hospital OT note · ${at}` : "Hospital OT note";
    return { state: "signed", origin: "record", author: signer ?? "Hospital OT note", at, stateLine, sections: recorded, notRecorded: [] };
  }
  if (!stores.forceAi && store?.saved && kept && hasLines(kept)) {
    const author = surgeonName(pack) ?? "the surgeon";
    return { state: "draft", origin: "store", author, at: null, stateLine: `Draft by ${author} · not signed`, sections: sectionsOf(kept), notRecorded: [] };
  }

  // The AI draft: composed from the room and the record, without the hospital's note.
  const hard: Hard = hardSections(pack, { saved, cvp: context.cvp });
  const lines: Partial<Record<SectionKey, OpLine[]>> = { ...hard };
  const steps = stores.ai?.steps ?? [];
  const film = steps.filter((line) => line.source === "FILM");
  if (film.length) lines.film = film;
  const room = roomLines(steps.filter((line) => line.source === "HEARD"));
  if (room.length) lines.room = room;
  const sections = sectionsOf(lines).map((section) => (section.key === "team" && !section.lines.some((line) => line.source === "BOOKING") ? { ...section, title: "Anaesthesia" } : section));
  const note: OpNote = { state: "ai", origin: "ai", author: null, at: null, stateLine: "AI draft · not written or signed by the surgeon", sections, notRecorded: notRecordedOf(lines) };
  if (stores.ai) note.leftOut = stores.ai.left_out;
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
