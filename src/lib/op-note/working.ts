import type { CasePack } from "@/lib/case-types";
import { plainCaseLabel } from "@/lib/case-label";
import { conflicts, shownLines, unresolvedConflicts, type BeatSheet, type NoteAgentState } from "@/lib/note-agent";
import { openProposals, withUnplaced, type Candidate } from "@/lib/note-agent/extras";
import { surgeonFacts } from "@/lib/note-agent/surgeon";
import { speakerLabel } from "@/lib/transcript";
import { nameCase } from "@/lib/case-history/calm";
import { NOT_SIGNED, fillFromCase, fromStore, layout, signedAt, signedLine } from "./compose";
import { hardSections } from "./hard";
import { MISSING_WORD, V2_SECTIONS, filmHome, sectionOf, slotForSection, type V2Key } from "./sections";
import { tidyHospital } from "./normalise";
import type { NoteSeedSource } from "@/lib/case-types";
import type { OpLine, OpSection, SurgeonStore } from "./types";

// The working note: the note the Surgeon note tab is drawn from (Surgeon note v2, P2). The 18 sections in order, from the session's store lines (with their line ids),
// then the lines the case itself holds for the sections the store leaves empty (marked origin "case"), then "Not recorded". Room proposals sit under their section.

/** One open proposal of the room, the film or the record for a slot of the sheet (the existing proposal row). */
export type RoomRow = { id: string; text: string; source: NoteSeedSource; who: string; t_ms: number | null; slot: string };
/** Two values for one fact, none picked yet: the surgeon picks one before signing. */
export type PickRow = { slot: string; options: { lineId: string; text: string; source: NoteSeedSource; /** The record's or the PAC's own mark for the figure. */ mark?: "RECORD" | "PAC" }[] };
export type WorkingSection = OpSection & {
  required: boolean;
  noneAllowed: boolean;
  /** The slot a new line of this section is stored under for this sheet; null for Signature. */
  slot: string | null;
  /** Nothing in the section is a real line. */
  empty: boolean;
  /** The section has lines but a required part is still missing ("Surgeon not recorded", "Blood loss not recorded"). */
  gap?: string;
  /** The words of the None button for a section that allows none ("None.", "No drain."). */
  noneText: string | null;
  pick?: PickRow;
  room: RoomRow[];
};
export type WorkingNote = {
  state: "draft" | "signed";
  /** "Draft, not signed" or "Signed at <time>[ by <name>]". */
  stateLine: string;
  author: string | null;
  at: string | null;
  header: { procedure: string; age: number | null; sex: "male" | "female" | null; date: string | null };
  sections: WorkingSection[];
  /** Room speech or typed words that fit no section, with the sections they can be sent to. */
  notPlaced: { id: string; text: string; source: NoteSeedSource; t_ms: number | null }[];
  sendTo: { key: V2Key; title: string; slot: string }[];
  /** Why the note cannot be signed yet; empty when it can. */
  blocked: string;
  canSign: boolean;
  /** The words of "Same as pre-operative" (the pre-operative diagnosis line as the note holds it), null when the note holds none. */
  samePreop: string | null;
};

const NONE_TEXT: Partial<Record<V2Key, string>> = { specimens: "None.", implants: "None.", complications: "None.", drains: "No drain." };

/** The store the note reads: the session's view of the note (lines with their ids, picks, signature) as the Case history reads it from the file. */
export function storeOf(state: NoteAgentState, saved: boolean): NonNullable<SurgeonStore> {
  return {
    signed: state.signed === true,
    saved,
    signedClock: state.signedClock ?? null,
    signedAt: state.signedAt ?? null,
    lines: state.lines.map((line) => ({ id: line.id, slot: line.slot, text: line.text, value: line.value, source: line.source, t_rel_ms: line.t_rel_ms })),
    picks: state.picks,
  };
}

const PERSON = new Set(["surgeon", "assistant", "anaesthetist"]);
const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function workingNoteFor(
  pack: CasePack,
  stores: { rawNote?: string | null; rawFields?: Record<string, string> | null },
  session: { sheet: BeatSheet; state: NoteAgentState; saved: boolean; candidates: Candidate[] },
): WorkingNote {
  const { sheet, state } = session;
  const store = storeOf(state, session.saved);
  // The lines the pick rules leave: a slot with two values and none picked shows the choice, not the lines.
  const only = new Set<number>();
  for (const slot of sheet.slots) for (const entry of shownLines(state, slot.id)) only.add(entry.index);
  // A line of a slot the sheet no longer names is still shown (a stored note of an older sheet).
  state.lines.forEach((line, index) => { if (!sheet.slots.some((slot) => slot.id === line.slot)) only.add(index); });
  const kept = store.lines.length ? fromStore(store, { only }) : { lines: {}, surgeon: false, bloodLoss: false, named: null };
  const hard = hardSections(pack, { saved: store.saved ? { lines: store.lines, picks: store.picks } : null });
  const filled = fillFromCase(pack, kept, hard);
  // A line the case holds (not the store) says so: Edit saves a copy of it into the store.
  const tagged = { ...filled, lines: Object.fromEntries(Object.entries(filled.lines).map(([key, list]) => {
    const own = new Set(kept.lines[key as keyof typeof kept.lines] ?? []);
    // While two figures wait for a pick, the record's own figure is not shown as a third.
    const pickOpen = key === "blood" && unresolvedConflicts(state).some((entry) => sectionOf(entry.slot) === "blood");
    return [key, (list ?? []).filter((line) => !pickOpen || own.has(line)).map((line) => (own.has(line) ? line : { ...line, origin: "case" as const }))];
  })) };
  const at = state.signed ? signedAt(store) : null;
  const author = state.signed && kept.named ? nameCase(kept.named) : null;
  const signature: OpLine = state.signed ? signedLine(author, at, "SURGEON") : NOT_SIGNED;
  const { sections, missing: absent } = layout(tagged, signature);

  const { bySlot, notPlaced } = openProposals(withUnplaced(session.candidates, state), state);
  const rowsOf = new Map<V2Key, RoomRow[]>();
  for (const [slot, list] of Object.entries(bySlot)) {
    const slotKey = sectionOf(slot);
    for (const candidate of list) {
      // A film line is shown where the stored line is shown (filmHome), so the section a row is offered in is the section it lands in.
      const key = candidate.source === "film" ? filmHome(slotKey, candidate.text) : slotKey;
      const rows = rowsOf.get(key) ?? [];
      rows.push({ id: candidate.id, text: candidate.text, source: candidate.source, who: speakerLabel(candidate.role), t_ms: candidate.t_rel_ms, slot });
      rowsOf.set(key, rows);
    }
  }
  // Unresolved picks, by section.
  const open = new Map(unresolvedConflicts(state).map((entry) => [entry.slot, entry]));
  const pickOf = (key: V2Key): PickRow | undefined => {
    for (const [slot, entry] of open) {
      if (sectionOf(slot) !== key) continue;
      return { slot, options: entry.options.map(({ line }) => ({ lineId: line.id ?? "", text: line.text, source: line.source, ...((line as { mark?: "RECORD" | "PAC" }).mark ? { mark: (line as { mark?: "RECORD" | "PAC" }).mark } : {}) })) };
    }
    return undefined;
  };
  // A section with two values waiting for a pick is not "not recorded": the pick is the reason.
  const pickWords = new Set(unresolvedConflicts(state).map((entry) => { const key = sectionOf(entry.slot); return MISSING_WORD[key] ?? V2_SECTIONS.find((item) => item.key === key)?.title; }));
  const missing = absent.filter((word) => !pickWords.has(word));
  const picking = conflicts(state).filter((entry) => open.has(entry.slot)).map((entry) => entry.slot);

  const out: WorkingSection[] = sections.map((section) => {
    const def = V2_SECTIONS.find((item) => item.key === section.key);
    const key = (def?.key ?? "steps") as V2Key;
    const real = section.lines.filter((line) => !line.notRecorded);
    // A line shown with its role ("Surgeon: Dr A") is the same line as the bare words of a proposal.
    const shown = new Set(real.flatMap((line) => [norm(line.text), norm(line.text.replace(/^\s*(?:surgeons?|assistants?|an(?:a)?esthetists?)\s*:\s*/i, ""))]));
    // A hospital proposal is tidied as its stored line is (case, spacing, the section's own label) before it is compared with what the section shows.
    const tidied = (row: RoomRow) => (row.source === "ot_note" ? tidyHospital(row.text, key, PERSON.has(row.slot)) || row.text : row.text);
    const room = def ? (rowsOf.get(key) ?? []).filter((row) => !shown.has(norm(tidied(row)))) : [];
    const pick = def ? pickOf(key) : undefined;
    return {
      ...section,
      required: def?.required ?? false,
      noneAllowed: def?.noneAllowed ?? false,
      slot: def ? slotForSection(sheet, key) : null,
      empty: real.length === 0,
      ...(def?.required && real.length && missing.includes(MISSING_WORD[key] ?? def.title) ? { gap: `${MISSING_WORD[key] ?? def.title} not recorded` } : {}),
      noneText: def?.noneAllowed ? NONE_TEXT[key] ?? "None." : null,
      ...(pick ? { pick } : {}),
      room,
    };
  });

  const preop = out.find((section) => section.key === "preop_dx")?.lines.find((line) => !line.notRecorded);
  const blockedBy: string[] = [];
  if (missing.length) blockedBy.push(`Before signing: ${missing.join(", ")}.`);
  const pickNames = picking.map((slot) => (sheet.slots.find((item) => item.id === slot)?.label ?? slot));
  if (pickNames.length) blockedBy.push(`Pick one value for ${pickNames.join(", ")}.`);

  const facts = surgeonFacts(pack.manifest, pack.meta);
  // A pack whose record holds no age or sex labels the patient "73 M": age and sex are read from that label only.
  const label = /^\s*(\d{1,3})\s*(?:y(?:ears?|rs?)?)?\s*([MF])\b/i.exec(pack.meta.patient ?? "");
  const age = facts.age ?? (label ? Number(label[1]) : null);
  const sex = facts.sex ?? (label ? (label[2].toUpperCase() === "M" ? "male" : "female") : null);
  const procedure = out.find((section) => section.key === "procedure")?.lines.find((line) => !line.notRecorded)?.text;
  return {
    state: state.signed ? "signed" : "draft",
    stateLine: state.signed ? `Signed${at ? ` at ${at}` : ""}${author ? ` by ${author}` : ""}` : "Draft, not signed",
    author,
    at,
    header: { procedure: procedure ?? plainCaseLabel(pack.meta.case_label), age, sex, date: pack.meta.date ?? null },
    sections: out,
    notPlaced: notPlaced.map((candidate) => ({ id: candidate.id, text: candidate.text, source: candidate.source, t_ms: candidate.t_rel_ms })),
    sendTo: V2_SECTIONS.flatMap((section) => { const slot = slotForSection(sheet, section.key); return slot ? [{ key: section.key, title: section.title, slot }] : []; }),
    blocked: state.signed ? "" : blockedBy.join(" "),
    canSign: !state.signed && blockedBy.length === 0,
    samePreop: preop ? preop.text : null,
  };
}
