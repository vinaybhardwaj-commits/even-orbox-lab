// The operative note of a case, as the Case history shows it. One shape for the card and for the chat.

/** signed: the surgeon's signed note (ours, or the hospital's final note). draft: the surgeon's unsigned draft. ai: written by code and the model from what the room recorded. */
export type NoteState = "signed" | "draft" | "ai";
/** Where a line comes from. "" is the surgeon's own typed word: no mark. */
export type NoteMark = "PAC" | "BOOKING" | "ROOM CLOCK" | "RECORD" | "MONITOR" | "HEARD" | "FILM" | "OT NOTE" | "SURGEON" | "";
export type { SectionKey, V2Key } from "./sections";
import type { SectionKey } from "./sections";

/** `t_ms`: the case time of the line (ms from the room clock t0), null when the line has no time of its own. */
/** `refs`: ids of the time-line rows or events the line is made from; in the AI state those rows are not drawn twice. */
/** `notRecorded`: the line "Not recorded" that stands in a section nothing filled. */
/** The working note (Surgeon note tab) also says where a line is kept: `id` and `slot` of a line of the surgeon's own store, `origin` "store", or "case" for a line the case itself holds (edit saves a copy into the store). */
export type OpLine = { text: string; source: NoteMark; t_ms: number | null; refs?: string[]; notRecorded?: boolean; id?: string; slot?: string; origin?: "store" | "case"; /** Ids of identical lines of the store shown here as one. */ dups?: string[] };
/** Every one of the 18 sections is present in every state; "other" follows them only when the hospital note has lines no field covered. */
export type OpSection = { key: SectionKey; title: string; lines: OpLine[] };

export type OpNote = {
  state: NoteState;
  /** Where the lines come from: our Surgeon note store, the hospital record, or the AI draft file. */
  origin: "store" | "record" | "ai";
  author: string | null;
  /** The state line at the right of the title, said only as far as the note holds. */
  stateLine: string;
  /** "11 Nov 2026 21:51": when a signed note was signed, as written. Null otherwise or when no time is held. */
  at: string | null;
  sections: OpSection[];
  /** The required sections that are empty (the words the card names under "Missing before signing"), in every state. */
  notRecorded: string[];
  /** Room speech that passed the relevance check, kept for the evidence and the chat. It is not a section of the note. */
  room?: OpLine[];
  /** AI state: film claims that PeskaVLP rejected and the step lines left out. */
  leftOut?: number;
};

/** What the Surgeon note store holds for the case (the GET of /api/note-agent): null when the case has no note sheet. */
export type SurgeonStore = {
  signed: boolean;
  /** The surgeon signed, answered or typed a line. Opening the note is not saving it. */
  saved: boolean;
  signedClock?: string | null;
  /** ISO moment of signing; absent on a note signed before it was stored. */
  signedAt?: string | null;
  lines: { id?: string; slot: string; text: string; value?: string; source?: string; t_rel_ms?: number | null }[];
  picks?: Record<string, number>;
} | null;

/** derived/ai-op-note.json: the steps the builder wrote, with how it was made. */
export type AiOpNote = {
  version: 1;
  built_at: string;
  model: string | null;
  /** How the steps were made: "model" (the guard passed), "captions" (the model's lines were refused or absent: the caption lines themselves), "none" (nothing to read). */
  steps_by: "model" | "captions" | "none";
  steps: OpLine[];
  /** Film claims left out because PeskaVLP rejected them. */
  left_out: number;
  counts: { film: number; heard: number; clock: number; booking: number; record: number; monitor: number };
  sections: OpSection[];
  not_recorded: string[];
  refusal?: string | null;
};

export type OpNoteStores = {
  surgeon: SurgeonStore;
  ai: AiOpNote | null;
  /** The text of the hospital's note as the record holds it (record.raw.ot_note.note). The pack the browser gets has no raw record, so the server reads this one field. */
  rawNote?: string | null;
  /** The other string fields of the raw note that the form labels (skin preparation, draping). */
  rawFields?: Record<string, string> | null;
  /** The demo option ?note=ai. */
  forceAi?: boolean;
  /**
   * The room classifier's verdicts (P3): a HEARD line of the AI draft is shown only when classified as a fact, in the classified section. Null: no classification is held, so no HEARD line is shown.
   * Undefined (scripts and fixtures that do not pass it): the relevance rules of relevance.ts, as before.
   */
  roomClasses?: import("@/lib/note-agent/extras").RoomLookup | null;
};
