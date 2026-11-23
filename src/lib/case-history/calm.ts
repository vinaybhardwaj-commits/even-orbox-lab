// Hospital notes are often typed in capitals. On screen and in the model's facts they read as sentences.

/** Short forms that stay in capitals. */
const KEEP = new Set(["ICU", "ASA", "PAC", "OT", "MAP", "HR", "BP", "IV", "IM", "NPO", "SASA", "SAS", "CT", "MRI", "ECG", "ECHO", "CBC", "RFT", "LFT", "TSH", "RBS", "GCS", "POD", "PCT", "FESS", "CVP", "ENT", "LOC", "NS", "TT", "ATD", "BD", "TID", "OD", "HS", "PRN", "SOS", "STAT", "DNS", "PRBC", "GA", "TKR", "NABH", "EBL", "ETCO2", "SPO2", "USG", "OPD", "ICP", "CSF", "MMA", "CSD", "INR", "HB", "WBC", "BUN", "NIMHANS", "E4M6V5", "FFP", "CBD", "GB", "HPE", "ETT", "LMA", "NG", "NGT", "DVT", "LMWH", "ABG", "LA", "SA", "IPD", "MP"]);
const SPECIAL: Record<string, string> = { ETCO2: "EtCO2", SPO2: "SpO2", HB: "Hb" };

const shouts = (text: string) => {
  const letters = text.replace(/[^A-Za-z]/g, "");
  return letters.length >= 8 && letters.replace(/[^A-Z]/g, "").length / letters.length >= 0.6;
};

/** Text typed in capitals becomes sentence case; other text is left as it is. */
export function calm(text: string): string {
  if (!shouts(text)) return text;
  let afterDr = false;
  let afterAsa = false;
  const words = text.split(/(\s+)/).map((part) => {
    if (/^\s+$/.test(part) || !part) return part;
    const core = part.replace(/[^A-Za-z0-9]/g, "");
    const upper = core.toUpperCase();
    // A Roman numeral after ASA ("ASA II") stays in capitals.
    if (afterAsa && /^[IVX]+$/.test(upper)) { afterAsa = false; return part.replace(core, upper); }
    afterAsa = upper === "ASA";
    if (KEEP.has(upper)) return part.replace(core, SPECIAL[upper] ?? upper);
    const lower = part.toLowerCase();
    const named = afterDr;
    afterDr = /^dr\.?$/i.test(core) || /^dr\.$/i.test(part);
    return named ? lower.replace(/[a-z]/, (c) => c.toUpperCase()) : lower;
  }).join("");
  const units = words.replace(/\b(\d+(?:\.\d+)?)\s*ml\b/gi, "$1 mL").replace(/\b(\d+(?:\.\d+)?)\s*(gm|mg|mcg|kg)\b/gi, (_m, n: string, u: string) => `${n} ${u.toLowerCase()}`);
  // Capital after a full stop, a line break or a colon that starts a line.
  return units.replace(/(^|[.!?]\s+|\n\s*)([a-z])/g, (_m, lead: string, c: string) => `${lead}${c.toUpperCase()}`);
}

/** True when a text still holds a word of four or more capitals that is not a short form. */
export const hasShouting = (text: string) => (text.match(/\b[A-Z]{4,}\b/g) ?? []).some((word) => !KEEP.has(word));

/** A person's name typed in capitals (a token with "/" or "." - initials, S/N, A.G. - stays as typed): "DR.ANIL SHARMA KS" becomes "Dr. Anil Sharma KS". Names in mixed case stay as written. */
export function nameCase(name: string): string {
  if (/[a-z]/.test(name)) return name;
  return name.replace(/\bdr\.?\s*/i, "Dr. ").split(/\s+/).filter(Boolean).map((word) => (/^dr\.$/i.test(word) ? "Dr." : /[\/.]/.test(word) ? word : word.length <= 2 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())).join(" ");
}
