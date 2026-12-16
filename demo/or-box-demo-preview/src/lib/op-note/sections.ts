import type { BeatSheet } from "@/lib/note-agent";

// The one section list of the operative note (Surgeon note v2, spec 2): 18 sections in a fixed order, plus "other" for hospital lines no field covered.
// Every slot of every sheet, every field of the hospital OT note form and every key the code fills maps to one of them through SLOT_TO_V2.

export type V2Key =
  | "procedure" | "team" | "times" | "preop_dx" | "postop_dx" | "approach" | "findings" | "steps" | "extra"
  | "specimens" | "implants" | "closure" | "drains" | "blood" | "complications" | "prophylaxis" | "postop" | "signature";
/** The 18 sections and the one trailing section for hospital lines no field covered. */
export type SectionKey = V2Key | "other";

export type V2Section = {
  key: V2Key;
  title: string;
  /** Required to sign (Joint Commission minimum, spec 2). */
  required: boolean;
  /** "None" is a complete answer (specimens, implants, drains, complications). */
  noneAllowed: boolean;
};

export const V2_SECTIONS: V2Section[] = [
  { key: "procedure", title: "Procedure", required: true, noneAllowed: false },
  { key: "team", title: "Team and anaesthesia", required: true, noneAllowed: false },
  { key: "times", title: "Date and times", required: false, noneAllowed: false },
  { key: "preop_dx", title: "Pre-operative diagnosis", required: false, noneAllowed: false },
  { key: "postop_dx", title: "Post-operative diagnosis", required: true, noneAllowed: false },
  { key: "approach", title: "Incision and approach", required: false, noneAllowed: false },
  { key: "findings", title: "Findings", required: true, noneAllowed: false },
  { key: "steps", title: "Steps", required: false, noneAllowed: false },
  { key: "extra", title: "Extra procedures", required: false, noneAllowed: false },
  { key: "specimens", title: "Specimens and tissue removed", required: true, noneAllowed: true },
  { key: "implants", title: "Implants", required: false, noneAllowed: true },
  { key: "closure", title: "Closure and counts", required: false, noneAllowed: false },
  { key: "drains", title: "Drains", required: false, noneAllowed: true },
  { key: "blood", title: "Blood loss and blood given", required: true, noneAllowed: false },
  { key: "complications", title: "Complications", required: true, noneAllowed: true },
  { key: "prophylaxis", title: "Antibiotic and thromboprophylaxis", required: false, noneAllowed: false },
  { key: "postop", title: "Post-operative instructions", required: false, noneAllowed: false },
  { key: "signature", title: "Signature", required: false, noneAllowed: false },
];

/** The trailing, non-core section: lines of the hospital note that no field covered. */
export const OTHER_SECTION = { key: "other" as const, title: "Other lines in the hospital note" };

export const V2_TITLE: Record<SectionKey, string> = { ...Object.fromEntries(V2_SECTIONS.map((section) => [section.key, section.title])), other: OTHER_SECTION.title } as Record<SectionKey, string>;

/** What the "Missing before signing" list calls a required section. */
export const MISSING_WORD: Partial<Record<V2Key, string>> = { team: "Surgeon", blood: "Blood loss", specimens: "Specimens" };

const group = (key: V2Key, ids: string[]): [string, V2Key][] => ids.map((id): [string, V2Key] => [id, key]);

/**
 * Slot id of a sheet (the four sheets and the Surgeon note's extra slots), field of the hospital OT note form, or key the code fills -> the v2 section.
 * One table for all three: the same word means the same section everywhere. A name not listed here goes to "steps" (see sectionOf).
 */
export const SLOT_TO_V2: Record<string, V2Key> = Object.fromEntries([
  // 1 Procedure and urgency
  ...group("procedure", ["procedure_performed", "procedure", "elective_emergency", "operation", "indication_side"]),
  // 2 Team and anaesthesia (one slot may hold surgeon, assistant and anaesthetist as "Role: name; ...")
  ...group("team", ["surgeon_assistants", "surgeon", "assistant", "assistants", "anaesthetist", "anaesthesia", "anaesthesia_airway"]),
  // 3 Date and times
  ...group("times", ["operation_times", "operation_time", "from", "to"]),
  // 4 Pre-operative diagnosis (the wound indication states the reason; the side indication names the operation and its side, so it is the procedure)
  ...group("preop_dx", ["pre_op_diagnosis", "diagnosis", "indication_wound"]),
  // 5 Post-operative diagnosis
  ...group("postop_dx", ["postop_diagnosis"]),
  // 6 Incision and approach
  ...group("approach", ["ports", "approach", "incision", "side", "position"]),
  // 7 Findings (the critical view of safety and adhesions are findings)
  ...group("findings", ["findings", "exploration", "cvs", "adhesions"]),
  // 8 Steps
  ...group("steps", ["steps", "tourniquet", "bone_cuts", "cement", "calot", "gb_off_bed", "cd_control", "ca_control", "ioc", "equipment", "debridement_irrigation", "bone_dental", "scrubbing", "pat-a-drap"]),
  // 9 Extra procedures
  ...group("extra", ["extra_procedure", "extra_procedures", "bailout"]),
  // 10 Specimens and tissue removed
  ...group("specimens", ["specimens", "extraction"]),
  // 11 Implants (the TKR slot "implant" holds the sizes, cement sizes included; the "cement" slot is a step)
  ...group("implants", ["implants", "implant"]),
  // 12 Closure and counts
  ...group("closure", ["counts", "dressing", "skin_closure", "deep_repair", "mucosal_repair", "close", "closure"]),
  // 13 Drains
  ...group("drains", ["packing_drain", "drain", "drains"]),
  // 14 Blood loss and blood given
  ...group("blood", ["transfusion", "blood_given", "blood_loss", "ebl"]),
  // 15 Complications
  ...group("complications", ["complications", "spill"]),
  // 16 Antibiotic and thromboprophylaxis
  ...group("prophylaxis", ["antibiotic", "antibiotic_txa", "antibiotic_prophylaxis"]),
  // 17 Post-operative instructions
  ...group("postop", ["postop", "postop_plan", "post_op_orders"]),
]);

/** The keys the code fills in hard.ts and compose.ts (the AI draft), as v2 sections. */
export const HARD_TO_V2: Record<string, V2Key> = { procedure: "procedure", team: "team", times: "times", preop_dx: "preop_dx", prophylaxis: "prophylaxis", blood: "blood", drains: "drains", film: "steps" };

/** The v2 section of a slot id or form field; a name not in the table is a step. `listed` tells the two cases apart. */
export const sectionOf = (name: string): V2Key => SLOT_TO_V2[name] ?? "steps";
export const isListed = (name: string): boolean => name in SLOT_TO_V2;

/** A text that is not an operation (a monitor-only case's booking, a record that says nothing): never shown as the procedure. */
export const NOT_AN_OPERATION = /monitor export|physio|not in this (?:pack|record)/i;
/** A film line that names an implant goes to Implants; every other film line is a step. */
export const IMPLANT_WORDS = /\b(?:implants?|plates?|screws?|mesh|prosthes[ie]s|prosthetic)\b/i;
/** The section of a line whose source is the film: Steps, or Implants when it names an implant, whatever slot it came with. */
export const filmSection = (text: string): V2Key => (IMPLANT_WORDS.test(text) ? "implants" : "steps");
const DRAIN_WORDS = /\bdrain/i;
/**
 * The section a line from the film is shown in, given the section of the slot it was filed under: Steps or Implants by filmSection, except that a line filed under Drains or Implants
 * that names a drain or an implant stays in the slot's section. The one rule for the proposal row and for the stored line, so the section a row is offered in is the section it lands in.
 */
export const filmHome = (slotKey: V2Key, text: string): V2Key => {
  if (slotKey === "drains" && DRAIN_WORDS.test(text)) return "drains";
  if (slotKey === "implants" && IMPLANT_WORDS.test(text)) return "implants";
  return filmSection(text);
};

/**
 * The slot a new line of a section is stored under: the first slot of the sheet (the extended one) that holds the section, in this fixed order.
 * Blood loss before the transfusion slot, the surgeon before the assistant, steps first, and so on. Signature has no slot (the signature is the sign action).
 */
export const SLOT_PREFERENCE: Record<V2Key, string[]> = {
  procedure: ["procedure_performed", "procedure", "operation", "indication_side", "elective_emergency"],
  team: ["surgeon", "assistant", "anaesthetist", "surgeon_assistants", "anaesthesia", "anaesthesia_airway"],
  times: ["operation_times", "operation_time", "from", "to"],
  preop_dx: ["pre_op_diagnosis", "diagnosis", "indication_wound"],
  postop_dx: ["postop_diagnosis"],
  approach: ["approach", "ports", "incision", "side", "position"],
  findings: ["findings", "exploration", "cvs", "adhesions"],
  steps: ["steps"],
  extra: ["extra_procedures", "extra_procedure", "bailout"],
  specimens: ["specimens", "extraction"],
  implants: ["implants", "implant"],
  closure: ["closure", "close", "skin_closure", "counts", "dressing", "deep_repair", "mucosal_repair"],
  drains: ["drains", "drain", "packing_drain"],
  blood: ["blood_loss", "transfusion", "blood_given", "ebl"],
  complications: ["complications"],
  prophylaxis: ["antibiotic_prophylaxis", "antibiotic", "antibiotic_txa"],
  postop: ["postop_plan", "postop", "post_op_orders"],
  signature: [],
};

/** The slot a new line in this section is stored under for this sheet, or null (Signature, or a sheet with no slot for it: extendSheet makes sure every other section has one). */
export function slotForSection(sheet: Pick<BeatSheet, "slots">, key: V2Key): string | null {
  const ids = new Set(sheet.slots.map((slot) => slot.id));
  return SLOT_PREFERENCE[key]?.find((id) => ids.has(id)) ?? null;
}
