import { calm, nameCase } from "@/lib/case-history/calm";
import type { V2Key } from "./sections";

// Hospital text for the note: case, spacing and doubled labels are tidied, words are never changed (spec 3).

/** A leading label that only repeats the field's own title ("Drain: No drain." under Drains). Per section, the words it may say. */
const OWN_LABEL: Partial<Record<V2Key, RegExp>> = {
  procedure: /^(?:procedure|operation)(?:\s+performed)?/i,
  team: /^(?:surgeon|assistants?|anaesthetist|team)/i,
  preop_dx: /^(?:pre[- ]?op(?:erative)?\s+diagnosis|diagnosis)/i,
  postop_dx: /^post[- ]?op(?:erative)?\s+diagnosis/i,
  findings: /^(?:operative\s+)?findings?/i,
  steps: /^(?:steps(?:\s+of\s+the\s+operation)?|operative\s+(?:steps|details))/i,
  specimens: /^specimens?/i,
  implants: /^implants?/i,
  drains: /^(?:drains?|packing)/i,
  blood: /^(?:blood\s+loss|ebl|blood\s+given|red\s+cells(?:\s+given)?)/i,
  complications: /^complications?/i,
  postop: /^post[- ]?op(?:erative)?\s+(?:orders|instructions|plan)/i,
};

/** Spaces collapsed, ".." made ".", a space before a stop or comma removed. Ellipses stay. */
export function tidySpacing(text: string): string {
  return text
    .replace(/[ \t]+/g, " ")
    .replace(/(?<!\.)\.\.(?!\.)/g, ".")
    .replace(/\s+([.,;:])/g, "$1")
    // "1800ML" and "500 Ml" read "1800 mL" (a unit spelt in capitals; the figure stays).
    .replace(/\b(\d+(?:\.\d+)?)\s*ml\b/gi, "$1 mL")
    .trim();
}

/** The label of the field's own title taken off the front: "Drain: No drain." -> "No drain.". Nothing else is cut, and a line that is only the label stays as it is. */
export function withoutOwnLabel(text: string, section: V2Key): string {
  const pattern = OWN_LABEL[section];
  if (!pattern) return text;
  const found = new RegExp(`${pattern.source}\\s*[:\\-–]\\s*(\\S[\\s\\S]*)$`, "i").exec(text);
  if (!found) return text;
  const rest = found[1].trim();
  return rest.replace(/^./, (c) => c.toUpperCase());
}

/** Spacing and case only: a hospital line typed in capitals reads as a sentence, a name as a name. `person`: a name field (surgeon, assistants, anaesthetist). */
export function tidyCase(text: string, person = false): string {
  const spaced = tidySpacing(text);
  return person ? nameCase(spaced) : calm(spaced);
}

/** A hospital line as the note card shows it: tidied, and without a leading label that repeats the section's own title. */
export function tidyHospital(text: string, section: V2Key, person = false): string {
  return withoutOwnLabel(tidyCase(text, person), section);
}
