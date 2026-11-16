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
/** Fields the raw note of the hospital form holds beside its text, with the label of each (the form's own words for the field). */
const RAW_EXTRA: Record<string, string> = { scrubbing: "Skin preparation", "pat-a-drap": "Draping" };
/** A raw line that is a label of the form with nothing under it, or an empty numbered item: it is not a line of the note. */
const bareLine = (line: string) => /^\d+\.?\s*$/.test(line) || /^ot time$/i.test(line) || FORM.some((field) => field.label.toLowerCase() === line.toLowerCase());
const norm = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** The hospital's OT note as the form draws it: each field with its label, in the form's order (the raw note's order when the raw text is held), the value as written. */
function fromRecord(pack: CasePack, rawNote: string | null | undefined, rawFields: Record<string, string> | null | undefined): OpSection[] | null {
  const mark: NoteMark = "OT NOTE";
  const note = (recordV2(pack).otNote ?? {}) as Record<string, unknown>;
  const time = (value: unknown) => (isoStamp(String(value)) ?? String(value));
  const valueLines = (key: string): string[] => {
    const value = key === "ebl" ? (note.ebl_text ?? note.ebl_ml) : key === "blood_given" ? (typeof note.blood_given === "boolean" ? (note.blood_given ? "Yes" : "No") : undefined) : note[key];
    if (value === undefined || value === null) return [];
    return (Array.isArray(value) ? value.map(String) : key === "from" || key === "to" ? [time(value)] : String(value).split(/\r?\n/)).map((part) => part.trim()).filter(Boolean);
  };
  const line = (text: string) => ({ text, source: mark, t_ms: null }) as OpLine;
  const section = (key: string, label: string, lines: string[]): OpSection => ({ key: key === "post_op_orders" ? "postop" : "form", title: label, lines: lines.map(line) });
  const raw = rawNote && rawNote.trim() ? rawNote : null;
  if (!raw) {
    const out = FORM.map(({ key, label }) => section(key, label, valueLines(key))).filter((item) => item.lines.length);
    return out.length ? out : null;
  }
  // Raw text held: each non-empty raw line goes under the field whose value holds it; the fields stand in the order of the raw text.
  const fields = [...FORM.filter((f) => f.key !== "from" && f.key !== "to").map((f) => ({ ...f, held: valueLines(f.key).map(norm) })), ...Object.entries(RAW_EXTRA).filter(([k]) => rawFields?.[k]?.trim()).map(([k, label]) => ({ key: `raw:${k}`, label, held: [norm(rawFields![k])] }))];
  const own = new Map<string, string[]>();
  const first = new Map<string, number>();
  const other: string[] = [];
  const bool = (text: string) => (/^(?:yes|true)$/i.test(text) ? "Yes" : /^(?:no|false)$/i.test(text) ? "No" : null);
  raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((text, index) => {
    if (bareLine(text)) { if (/^ot time$/i.test(text)) first.set("times", index); return; }
    const n = norm(text);
    const hit = fields.find((f) => f.held.includes(n) || (f.key === "blood_given" && bool(text) !== null && f.held.includes(norm(bool(text)!))) || (n.length > 20 && f.held.some((h) => h.length > 20 && (h.includes(n) || n.includes(h)))));
    if (!hit) { other.push(text); return; }
    (own.get(hit.key) ?? own.set(hit.key, []).get(hit.key)!).push(text);
    if (!first.has(hit.key)) first.set(hit.key, index);
  });
  const out: { at: number; item: OpSection }[] = fields.filter((f) => own.has(f.key)).map((f) => ({ at: first.get(f.key)!, item: section(f.key, f.label, own.get(f.key)!) }));
  // The record's machine timestamps stand where the form's "OT Time" is.
  for (const [key, label] of [["from", "OT time from"], ["to", "OT time to"]] as const) {
    const lines = valueLines(key);
    if (lines.length) out.push({ at: (first.get("times") ?? -1) + (key === "to" ? 0.5 : 0), item: section(key, label, lines) });
  }
  const sorted = out.sort((a, b) => a.at - b.at).map((x) => x.item);
  if (other.length) sorted.push(section("other", "Other lines in the note", other));
  return sorted.length ? sorted : null;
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
  const recorded = stores.forceAi ? null : fromRecord(pack, stores.rawNote, stores.rawFields);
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

/** What a covering doctor needs first from the room: a drug or dose, blood or fluid, an airway device, the side or site, a count, a specimen, a complication. Chosen by the words of the line (which are the cited input's own words). */
const FIRST: RegExp[] = [
  /\b(?:mg|mcg|ml|gram|grams|dose|tablet|injection|inj|antibiotic|cefazolin|fentanyl|propofol|ketamine|atracurium|rocuronium|ondansetron|dexamethasone|paracetamol|heparin|tranexamic|noradrenaline|adrenaline|phenylephrine|ephedrine)\b|\d\s*g\b/i,
  /\b(?:blood|saline|fluid|fluids|prbc|pint|pints|plasma|ringer|units?|transfus\w*|loss)\b/i,
  /\b(?:tube|mask|lma|laryngoscope|bougie|intubat\w*|extubat\w*|airway|ett|cuff)\b/i,
  /\b(?:left|right|side|bilateral|incision|site)\b/i,
  /\b(?:count|counts|swab|swabs|gauze|packs?|mop|mops)\b/i,
  /\b(?:specimen|sample|histopathology|biopsy)\b/i,
  /\b(?:bleed\w*|injury|tear|leak|complication|arrest|spike|hypotension|unstable)\b/i,
];
/** Four lines at most: the ones that say one of those things first (the earlier the kind of thing, the earlier the line), then the others; shown in time order. */
export function roomLines(heard: OpLine[]): OpLine[] {
  const rank = (text: string) => { const i = FIRST.findIndex((re) => re.test(text)); return i < 0 ? FIRST.length : i; };
  return heard.map((line, index) => ({ line, index, rank: rank(line.text) })).sort((a, b) => a.rank - b.rank || a.index - b.index).slice(0, 4).map((item) => item.line).sort((a, b) => (a.t_ms ?? 0) - (b.t_ms ?? 0));
}

/** The note as lines of text for the chat: "Section: line" with the state first. Marks name where each line comes from. */
export function noteAsSources(note: OpNote): { label: string; text: string }[] {
  const state = note.state === "ai" ? "AI draft, not written or signed by the surgeon" : note.state === "draft" ? `Draft by ${note.author ?? "the surgeon"}, not signed` : `Signed operative note${note.author ? ` by ${note.author}` : ""}`;
  return note.sections.map((section) => ({ label: `Operative note (${state}), ${section.title}`, text: section.lines.map((line) => line.text).join(" ") }));
}
