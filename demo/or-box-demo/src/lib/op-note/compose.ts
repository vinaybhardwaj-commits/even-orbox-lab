import type { CasePack } from "@/lib/case-types";
import { calm, nameCase } from "@/lib/case-history/calm";
import { TEAM_SLOTS, isRoomFact, matchSlot, roomSection, type RoomLookup } from "@/lib/note-agent/extras";
import { resolveSurgeonSheet } from "@/lib/note-agent/surgeon";
import { recordV2 } from "@/lib/record-v2";
import type { SavedNote } from "@/lib/risk";
import { hardSections, heardDrugLines, type Hard } from "./hard";
import { bareSigner } from "./signer";
import { tidyHospital, tidySpacing, withoutOwnLabel } from "./normalise";
import { HARD_TO_V2, MISSING_WORD, NOT_AN_OPERATION, OTHER_SECTION, V2_SECTIONS, filmHome, filmSection, sectionOf, type SectionKey, type V2Key } from "./sections";
import type { NoteMark, OpLine, OpNote, OpNoteStores, OpSection, SurgeonStore } from "./types";

/**
 * The one source of the operative note: the Case history card and the chat both read this.
 * Order of sources: (1) a note signed in our Surgeon note; (2) the hospital's OT note held in the pack record, shown as the surgeon's note;
 * (3) the unsigned draft in the Surgeon note store; (4) the AI draft. `stores.forceAi` (the page option ?note=ai) takes the fourth for any case.
 * Times come from the room clock and blood loss and red cells from the Handover facts in the AI draft: no note is a source of them there.
 * Every state is laid out on the 18 sections of sections.ts, in that order; a section nothing filled holds one line "Not recorded" (V's ruling D3).
 */

// "none": words a person typed, kept with no origin of their own (older stores): shown as the surgeon's.
const SEED_MARK: Record<string, NoteMark> = { none: "SURGEON", surgeon: "SURGEON", ot_note: "OT NOTE", heard: "HEARD", film: "FILM", monitor: "MONITOR" };
const PERSON_SLOTS = new Set(["surgeon", "assistant", "anaesthetist"]);
const ANY_ROLE = /^\s*(?:surgeons?|assistants?|an(?:a)?esthetists?)\b/i;
/** A line of a person slot is shown with the role ("Surgeon: Dr A") unless its words already start with it. */
const ROLE_OF_SLOT: Record<string, { word: string; test: RegExp }> = {
  surgeon: { word: "Surgeon", test: /^\s*surgeons?\b/i },
  assistant: { word: "Assistant", test: /^\s*assistants?\b/i },
  anaesthetist: { word: "Anaesthetist", test: /^\s*an(?:a)?esthetists?\b/i },
};

type Lines = Partial<Record<SectionKey, OpLine[]>>;
/** The lines of a state by section, and the two facts the section lists cannot say alone: a surgeon is named, a blood loss is stated. */
export type Built = { lines: Lines; surgeon: boolean; bloodLoss: boolean; /** The name the note's own Surgeon line gives (our store note). */ named?: string | null };

const notRecordedLine = (): OpLine => ({ text: "Not recorded", source: "", t_ms: null, notRecorded: true });
const push = (lines: Lines, key: SectionKey, line: OpLine) => { (lines[key] ??= []).push(line); };

/** The 18 sections in order, each with its lines or the line "Not recorded"; the signature line as given; "other" last when it has lines. */
export function layout(built: Built, signature: OpLine): { sections: OpSection[]; missing: string[] } {
  const sections: OpSection[] = V2_SECTIONS.map(({ key, title }) => {
    const list = key === "signature" ? [signature] : built.lines[key] ?? [];
    return { key, title, lines: list.length ? list : [notRecordedLine()] };
  });
  if (built.lines.other?.length) sections.push({ key: OTHER_SECTION.key, title: OTHER_SECTION.title, lines: built.lines.other });
  const empty = (key: V2Key) => (key === "team" ? !built.surgeon : key === "blood" ? !built.bloodLoss : !(built.lines[key]?.length));
  const missing = V2_SECTIONS.filter((section) => section.required && empty(section.key)).map((section) => MISSING_WORD[section.key] ?? section.title);
  return { sections, missing };
}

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

/**
 * The fields of the hospital's OT note form, in the form's order, with the form's own labels. `extra`: a field of the raw note beside its text.
 * `label`: the line starts with the form's label when the field shares its section with others or its title says more than the section's.
 */
const FORM: { key: string; title: string; extra?: string; label?: boolean; person?: boolean }[] = [
  { key: "procedure", title: "Procedure" }, { key: "surgeon", title: "Surgeon", label: true, person: true }, { key: "assistants", title: "Assistants", label: true, person: true }, { key: "anaesthetist", title: "Anaesthetist", label: true, person: true },
  { key: "from", title: "OT time", label: true }, { key: "equipment", title: "Equipment", label: true }, { key: "ebl", title: "Blood loss", label: true }, { key: "blood_given", title: "Blood given", label: true },
  { key: "position", title: "Position", label: true }, { key: "raw:scrubbing", title: "Skin preparation", extra: "scrubbing", label: true }, { key: "raw:pat-a-drap", title: "Draping", extra: "pat-a-drap", label: true },
  { key: "side", title: "Side", label: true }, { key: "incision", title: "Incision", label: true }, { key: "findings", title: "Findings" }, { key: "steps", title: "Steps" },
  { key: "drains", title: "Drains" }, { key: "specimens", title: "Specimens" }, { key: "implants", title: "Implants" }, { key: "complications", title: "Complications" }, { key: "post_op_orders", title: "Post-operative orders" },
];
const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

/** A field's lines as one text for the case check: the field's own typed capitals read as sentences together, so "UNDER GA" next to a long shouted line is cased too. */
function casedTogether(texts: string[], person: boolean): string[] {
  const spaced = texts.map(tidySpacing);
  if (person) return spaced.map((text) => nameCase(text));
  const joined = calm(spaced.join("\n")).split("\n");
  // A bare YES or NO typed in capitals (the blood-given field) reads Yes or No.
  return joined.map((text) => (/^(?:YES|NO|NIL|NONE)\.?$/.test(text) ? text.charAt(0) + text.slice(1).toLowerCase() : text));
}

/** The hospital's OT note as the form draws it, each field placed in its v2 section (the form's order within a section), the fields tidied for case and spacing and never reworded. */
function fromRecord(pack: CasePack, rawNote: string | null | undefined, rawFields: Record<string, string> | null | undefined): Built | null {
  const mark: NoteMark = "OT NOTE";
  const note = (recordV2(pack).otNote ?? {}) as Record<string, unknown>;
  const rawLines = (rawNote && rawNote.trim() ? rawNote.split(/\r?\n/) : []).map((l) => l.trim()).filter((l) => l && !/^\d+\.\s*$/.test(l) && !/^ot time$/i.test(l));
  // A raw line is covered when it equals, whitespace collapsed, a line of a field value; each field line covers one raw line.
  const free = rawLines.map((text) => ({ text, norm: collapse(text).toLowerCase(), used: false }));
  const cover = (text: string): string => {
    const hit = free.find((l) => !l.used && l.norm === collapse(text).toLowerCase());
    if (hit) { hit.used = true; return hit.text; }
    return text;
  };
  const line = (text: string): OpLine => ({ text, source: mark, t_ms: null });
  const valueLines = (key: string): string[] => {
    if (key.startsWith("raw:")) return [];
    const value = key === "ebl" ? (note.ebl_text ?? note.ebl_ml) : key === "blood_given" ? (typeof note.blood_given === "boolean" ? (note.blood_given ? "Yes" : "No") : undefined) : note[key];
    if (value === undefined || value === null) return [];
    const parts = Array.isArray(value) ? value.map(String) : key === "from" || key === "to" ? [isoStamp(String(value)) ?? String(value)] : String(value).split(/\r?\n/);
    return parts.map((part) => part.trim()).filter(Boolean);
  };
  const lines: Lines = {};
  let any = false;
  let surgeon = false;
  let bloodLoss = false;
  for (const { key, title, extra, label, person } of FORM) {
    let texts: string[];
    if (extra) {
      const v = rawFields?.[extra]?.trim();
      texts = v ? [cover(v)] : [];
    } else if (key === "blood_given") {
      // The raw text says YES or NO as typed: that line is the value.
      const mine = valueLines(key);
      const typed = free.find((l) => !l.used && (/^(?:yes|no)$/i.test(l.text)) && mine[0] && l.text.toLowerCase() === mine[0].toLowerCase());
      if (typed) typed.used = true;
      texts = typed ? [typed.text] : mine;
    } else if (key === "from") {
      const [f, t] = [valueLines("from")[0], valueLines("to")[0]];
      texts = f && t ? [`${f} to ${t}`] : f ? [f] : t ? [t] : [];
    } else texts = valueLines(key).map((text) => (key === "from" || key === "to" ? text : cover(text)));
    if (!texts.length) continue;
    const section = sectionOf(extra ?? key);
    if (section === "procedure" && texts.every((text) => NOT_AN_OPERATION.test(text))) continue;
    // A bare number in the pack's mL field is a number of mL: the label says so, the value stays.
    const name = key === "ebl" && texts.length === 1 && /^\d+(?:\.\d+)?$/.test(texts[0]) ? "Blood loss (mL)" : title;
    const cased = key === "from" ? texts : casedTogether(texts, Boolean(person));
    for (const text of cased) {
      const own = withoutOwnLabel(text, section);
      push(lines, section, line(label ? `${name}: ${own}` : own));
    }
    any = true;
    if (key === "surgeon") surgeon = true;
    if (key === "ebl") bloodLoss = true;
  }
  const other = free.filter((l) => !l.used).map((l) => l.text);
  if (other.length) { for (const text of casedTogether(other, false)) push(lines, "other", line(text)); any = true; }
  return any ? { lines, surgeon, bloodLoss } : null;
}

/** The lines of the surgeon's note in our store, by v2 section (the slot's section, a slot not listed is a step). Blood loss and fluids are the facts' own and are left to them. */
export function fromStore(store: NonNullable<SurgeonStore>, working?: { only: ReadonlySet<number> }): Built {
  const lines: Lines = {};
  let surgeon = false;
  let bloodLoss = false;
  let named: string | null = null;
  store.lines.forEach((line, index) => {
    // The working note shows only the lines the pick rules leave (a slot with two values, none picked, shows the choice instead).
    if (working && !working.only.has(index)) return;
    // A slot with two conflicting values shows the one the surgeon picked.
    const pick = store.picks?.[line.slot];
    if (line.value && pick !== undefined && pick !== index) return;
    let text = (line.text ?? "").trim();
    if (!text) return;
    // A line whose source is the film is a step (or an implant when it names one), whatever slot it came with.
    const key = line.source === "film" ? filmHome(sectionOf(line.slot), text) : sectionOf(line.slot);
    // A procedure text that is not an operation (a monitor-only case) is not shown.
    if (key === "procedure" && NOT_AN_OPERATION.test(text)) return;
    // The hospital's words (the OT note's lines preloaded into the Surgeon note) read as the Case history shows them: tidied, and without a label the section already says.
    if (line.source === "ot_note") text = tidyHospital(text, key, PERSON_SLOTS.has(line.slot)) || text;
    const mark = line.source ? SEED_MARK[line.source] ?? "" : "";
    // The name of the signer is read from the words as stored; the line is shown with its role (a bare name in a person slot is not read as a role).
    const stored = text;
    const role = ROLE_OF_SLOT[line.slot];
    if (role && !role.test.test(text) && !ANY_ROLE.test(text)) text = `${role.word}: ${text}`;
    // The same words twice in one section (one sentence the dictation placed under two slots) are shown once; the working note keeps the other ids so remove and edit reach both.
    const twin = (lines[key] ?? []).find((item) => item.text === text && item.source === mark);
    if (twin) { if (working && line.id) twin.dups = [...(twin.dups ?? []), line.id]; return; }
    push(lines, key, { text, source: mark, t_ms: typeof line.t_rel_ms === "number" ? line.t_rel_ms : null, ...(working ? { id: line.id, slot: line.slot, origin: "store" as const } : {}) });
    if (line.slot === "surgeon" || (line.slot === "surgeon_assistants" && /\bsurgeon\b/i.test(text))) {
      surgeon = true;
      // The surgeon the note itself names: the Surgeon line, or the "Surgeon: name" part of the team line.
      const found = line.slot === "surgeon" ? stored : /\bsurgeon\s*:\s*([^;]+)/i.exec(text)?.[1];
      const who = bareSigner(found);
      if (who && !named) named = who;
    }
    if (line.slot === "blood_loss") bloodLoss = true;
  });
  return { lines, surgeon, bloodLoss, named };
}

export const hasLines = (built: Built) => Object.values(built.lines).some((list) => list && list.length);
const FINAL_AT = /(\d{1,2} [A-Z][a-z]{2} \d{4} \d\d:\d\d)/;

/** The signature line, said only as far as the record holds it: "Signed by <name> at <time>" with the parts known; "Signed" alone when neither is. */
export const signedLine = (name: string | null, at: string | null, source: NoteMark): OpLine => ({ text: ["Signed", name ? `by ${name}` : "", at ? `at ${at}` : ""].filter(Boolean).join(" "), source, t_ms: null });
export const NOT_SIGNED: OpLine = { text: "Not signed", source: "", t_ms: null };
/** The OT time the hospital's note holds ("from to"), as the form draws it, or null. */
function recordTimes(pack: CasePack): OpLine[] {
  const note = recordV2(pack).otNote as Record<string, unknown> | null | undefined;
  const [from, to] = [note?.from, note?.to].map((value) => (value ? isoStamp(String(value)) ?? String(value).trim() : ""));
  const text = from && to ? `${from} to ${to}` : from || to;
  return text ? [{ text, source: "OT NOTE", t_ms: null }] : [];
}

/**
 * What the case itself holds for a section the state's own source left empty (not a note author's words): the date and times (the OT time of the record, else the room clock),
 * the PAC diagnosis, the booked team and the PAC's anaesthesia plan, an antibiotic of the interventions file, the Handover blood loss. Each line keeps its own source mark.
 */
export function fillFromCase(pack: CasePack, built: Built, hard: Hard): Built {
  const lines: Lines = { ...built.lines };
  // Outside the AI state a line from the room (HEARD) or the film is never added: only the record, the OT note, the PAC, the booking, the room clock and the monitor.
  const allowed = (line: OpLine) => line.source !== "HEARD" && line.source !== "FILM";
  const fill = (key: SectionKey, list: OpLine[] | undefined) => { const keep = list?.filter(allowed); if (keep?.length && !lines[key]?.length) lines[key] = keep; };
  fill("times", recordTimes(pack).length ? recordTimes(pack) : hard.times);
  fill("preop_dx", hard.preop_dx);
  fill("team", hard.team?.filter((line) => line.source === "BOOKING" || line.source === "PAC"));
  fill("prophylaxis", hard.prophylaxis);
  let { surgeon, bloodLoss } = built;
  if (lines.team !== built.lines.team && bookedSurgeon(pack)) surgeon = true;
  const loss = (hard.blood ?? []).filter((line) => /^Blood loss/.test(line.text) && allowed(line));
  if (!bloodLoss && loss.length) { lines.blood = [...(lines.blood ?? []), ...loss]; bloodLoss = true; }
  return { ...built, lines, surgeon, bloodLoss };
}

export const bookedSurgeon = (pack: CasePack) => (pack.meta.team ?? []).some((member) => /surgeon/i.test(member.role) && !/assistant/i.test(member.role) && member.name?.trim());

/** When a note of our store was signed, as "11 Nov 2026 21:51": the real moment in IST, else the clock the note holds, else null. */
export function signedAt(store: NonNullable<SurgeonStore>): string | null {
  const when = store.signedAt ? new Date(store.signedAt) : null;
  const stamp = when && Number.isFinite(when.getTime()) ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }).format(when).replace(",", "") : null;
  return stamp ?? (store.signedClock?.trim() || null);
}

export function operativeNoteFor(pack: CasePack, stores: OpNoteStores, context: { saved?: SavedNote; cvp?: boolean } = {}): OpNote {
  const store = stores.surgeon;
  const saved: SavedNote = context.saved ?? (store?.saved ? { lines: store.lines, picks: store.picks } : null);
  const recorded = stores.forceAi ? null : fromRecord(pack, stores.rawNote, stores.rawFields);
  const kept = store && store.lines.length ? fromStore(store) : null;
  const noLines: Built = { lines: {}, surgeon: false, bloodLoss: false, named: null };
  const hard: Hard = hardSections(pack, { saved, cvp: context.cvp });

  // Ranking: our signed note, the hospital's note, our unsigned draft, the AI draft.
  // A signed note stays signed even when no line of it is shown (the surgeon placed none): the case-fact lines and Not recorded fill it.
  if (!stores.forceAi && store?.signed) {
    // The real moment of signing in IST, else the clock the note holds. The signer is the one the note's own Surgeon line names: never the booking.
    const at = signedAt(store);
    const author = kept?.named ? nameCase(kept.named) : null;
    const { sections, missing } = layout(fillFromCase(pack, kept ?? noLines, hard), signedLine(author, at, "SURGEON"));
    return { state: "signed", origin: "store", author, at, stateLine: ["Signed", author, at].filter(Boolean).join(" · "), sections, notRecorded: missing };
  }
  if (recorded) {
    const note = recordV2(pack).otNote;
    // The operating surgeon is not a signature: "Signed" needs a signer (finalised-by) in the record.
    const signer = ((note as Record<string, unknown> | null)?.signed_by ?? (note as Record<string, unknown> | null)?.finalised_by ?? (note as Record<string, unknown> | null)?.finalized_by) as string | undefined;
    const at = isoStamp(note?.source) ?? FINAL_AT.exec(note?.source ?? "")?.[1] ?? null;
    const final = /\bfinal\b/i.test(note?.source ?? "");
    const stateLine = signer ? ["Signed", nameCase(signer), at].filter(Boolean).join(" · ") : final ? ["Hospital OT note", "final", at].filter(Boolean).join(" · ") : ["Hospital OT note", at].filter(Boolean).join(" · ");
    // The signature section says what the record holds: a signer when it has one, else that no signature is recorded, with the note's own time (the header's).
    const signature: OpLine = signer
      ? signedLine(nameCase(signer), at, "OT NOTE")
      : { text: ["Hospital OT note, no signature recorded", at ? `written ${at}` : ""].filter(Boolean).join(" · "), source: "OT NOTE", t_ms: null };
    const { sections, missing } = layout(fillFromCase(pack, recorded, hard), signature);
    return { state: "signed", origin: "record", author: signer ? nameCase(signer) : "Hospital OT note", at, stateLine, sections, notRecorded: missing };
  }
  if (!stores.forceAi && store?.saved && kept && hasLines(kept)) {
    const author = surgeonName(pack) ?? "the surgeon";
    const { sections, missing } = layout(fillFromCase(pack, kept, hard), NOT_SIGNED);
    return { state: "draft", origin: "store", author, at: null, stateLine: `Draft by ${author} · not signed`, sections, notRecorded: missing };
  }

  // The AI draft: composed from the room and the record, without the hospital's note.
  const lines: Lines = {};
  for (const [key, list] of Object.entries(hard)) for (const line of list ?? []) push(lines, HARD_TO_V2[key] ?? "steps", key === "drains" ? { ...line, text: withoutOwnLabel(line.text, "drains") } : line);
  const steps = stores.ai?.steps ?? [];
  for (const line of steps.filter((item) => item.source === "FILM")) push(lines, filmSection(line.text), line);
  // One fact once inside the card: a room line that a code line already states is left out (the code line stays).
  const codeText = Object.values(lines).flatMap((list) => (list ?? []).map((line) => line.text)).join(" ");
  const words = (text: string) => (text.replace(/^(?:Order|Plan|Question|Report): /, "").match(/[A-Za-z]{4,}/g) ?? []).map((w) => w.toLowerCase().replace(/(?:ing|ed|es|s)$/, ""));
  const held = new Set(words(codeText));
  const said = (line: OpLine) => { const w = words(line.text); return w.length >= 2 && w.filter((x) => held.has(x)).length / w.length >= 0.5; };
  const classes = stores.roomClasses;
  const room = roomLines([...heardDrugLines(pack), ...steps.filter((line) => line.source === "HEARD")].filter((line) => line.refs?.[0] === "drug" || !said(line)), classes);
  // A room line that passed the relevance check goes in the section its slot maps to, marked HEARD with its time (the AI state only; never a team slot).
  const sheet = resolveSurgeonSheet(pack.manifest)?.sheet ?? null;
  for (const line of room) {
    const plain = line.text.replace(/^Report: /, "");
    // With the classifier the section is the one the model gave the line; a drug line (no sentence) has no classification and goes by its words, as before.
    const slot = classes === undefined || line.refs?.[0] === "drug" ? (sheet ? matchSlot(sheet, plain, TEAM_SLOTS) : null) : null;
    const key = classes === undefined || line.refs?.[0] === "drug" ? (slot ? sectionOf(slot) : null) : roomSection(classes?.(plain) ?? null);
    if (!key || key === "team" || key === "signature") continue;
    push(lines, key, { ...line, text: plain.replace(/^./, (c) => c.toUpperCase()) });
  }
  const bloodLoss = (lines.blood ?? []).some((line) => /^Blood loss/.test(line.text));
  const { sections, missing } = layout({ lines, surgeon: bookedSurgeon(pack), bloodLoss }, NOT_SIGNED);
  const note: OpNote = { state: "ai", origin: "ai", author: null, at: null, stateLine: "AI draft · not written or signed by the surgeon", sections, notRecorded: missing };
  if (room.length) note.room = room;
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
/** The heard lines the AI builder wrote as an order, a plan or a question are not statements of fact. */
const NOT_A_REPORT = /^(?:Order|Plan|Question): /;
/** Four lines at most, only those that state a fact (isRoomFact; the builder's own Order, Plan and Question lines are refused): the ones that say one of the first things first, then the others; shown in time order. */
export function roomLines(heard: OpLine[], classes?: RoomLookup | null): OpLine[] {
  const rank = (text: string) => { const i = FIRST.findIndex((re) => re.test(text)); return i < 0 ? FIRST.length : i; };
  // A drug said in the room ("Report: fentanyl 100") is a drug line, not a sentence: it is not read for four words.
  // With the room classifier (P3) a sentence is kept when the model called it a fact (never a rule); with none held, no sentence is kept. Undefined: the relevance rules.
  const states = (text: string) => (classes === undefined ? isRoomFact(text) : roomSection(classes?.(text) ?? null) !== null);
  const facts = heard.filter((line) => !NOT_A_REPORT.test(line.text) && (line.refs?.[0] === "drug" || states(line.text.replace(/^Report: /, ""))));
  return facts.map((line, index) => ({ line, index, rank: line.refs?.[0] === "drug" ? -1 : rank(line.text) })).sort((a, b) => a.rank - b.rank || a.index - b.index).slice(0, 4).map((item) => item.line).sort((a, b) => (a.t_ms ?? 0) - (b.t_ms ?? 0));
}

/** The note as lines of text for the chat: "Section: line" with the state first. Marks name where each line comes from. "Not recorded" is not a source; the room lines stay a source of their own. */
export function noteAsSources(note: OpNote): { label: string; text: string }[] {
  const state = note.state === "ai" ? "AI draft, not written or signed by the surgeon" : note.state === "draft" ? `Draft by ${note.author ?? "the surgeon"}, not signed` : `Signed operative note${note.author ? ` by ${note.author}` : ""}`;
  const rows = note.sections.flatMap((section) => {
    const real = section.lines.filter((line) => !line.notRecorded);
    return real.length ? [{ label: `Operative note (${state}), ${section.title}`, text: real.map((line) => line.text).join(" ") }] : [];
  });
  if (note.room?.length) rows.push({ label: `Operative note (${state}), Said in the room`, text: note.room.map((line) => line.text).join(" ") });
  return rows;
}
