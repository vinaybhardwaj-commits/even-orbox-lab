// The operative note of a case, as the Case history shows it. One shape for the card and for the chat.

/** signed: the surgeon's signed note (ours, or the hospital's final note). draft: the surgeon's unsigned draft. ai: written by code and the model from what the room recorded. */
export type NoteState = "signed" | "draft" | "ai";
/** Where a line comes from. "" is the surgeon's own typed word: no mark. */
export type NoteMark = "PAC" | "BOOKING" | "ROOM CLOCK" | "RECORD" | "MONITOR" | "HEARD" | "FILM" | "OT NOTE" | "SURGEON" | "";
export type SectionKey = "procedure" | "team" | "times" | "findings" | "steps" | "film" | "room" | "blood" | "drains" | "closure" | "postop";

/** `t_ms`: the case time of the line (ms from the room clock t0), null when the line has no time of its own. */
/** `refs`: ids of the time-line rows or events the line is made from; in the AI state those rows are not drawn twice. */
export type OpLine = { text: string; source: NoteMark; t_ms: number | null; refs?: string[] };
/** "form" and "note": a hospital note shown as written (a field of its form, or its raw text). */
export type OpSection = { key: SectionKey | "form" | "note" | "other"; title: string; lines: OpLine[] };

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
  /** The sheet items no source gave. Listed in the AI state only. */
  notRecorded: string[];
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
  lines: { slot: string; text: string; value?: string; source?: string; t_rel_ms?: number | null }[];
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
};

export const SECTIONS: { key: SectionKey; title: string }[] = [
  { key: "procedure", title: "Procedure" },
  { key: "team", title: "Team and anaesthesia" },
  { key: "times", title: "Times" },
  { key: "findings", title: "Findings" },
  { key: "steps", title: "Steps" },
  { key: "film", title: "Steps seen on film" },
  { key: "room", title: "Said in the room" },
  { key: "blood", title: "Blood loss and fluids" },
  { key: "drains", title: "Drains, specimen and counts" },
  { key: "closure", title: "Closure" },
  { key: "postop", title: "Post-operative orders" },
];

/** What each section is called in the line "Not recorded". */
export const NOT_RECORDED_WORDS: Record<SectionKey, string> = {
  procedure: "procedure",
  team: "team and anaesthesia",
  times: "times",
  findings: "findings",
  steps: "operative steps",
  film: "steps seen on film",
  room: "said in the room",
  blood: "blood loss and fluids",
  drains: "drains",
  closure: "closure",
  postop: "post-operative orders",
};
