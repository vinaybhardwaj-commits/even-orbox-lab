/** Acronyms the record writes in capitals; every other all-caps word in an event label is lowered. */
const ACRONYMS = new Set(["NIBP", "ABP", "SPO2", "ETCO2", "PACU", "PICO", "TKR", "ASA", "EMR", "ECG", "CVS", "PAC", "MAP", "EBL", "DVT", "OT", "IV", "RR", "HR"]);

/** Event labels are written in sentence case: "Time Out INCOMPLETE" reads "Time Out incomplete", an all-caps label reads "Time out incomplete". */
export function sentenceLabel(label: string): string {
  if (typeof label !== "string" || !label) return label;
  const letters = label.replace(/[^A-Za-z]/g, "");
  const whole = letters.length >= 4 && label === label.toUpperCase();
  const word = (w: string) => (ACRONYMS.has(w) ? w : w.toLowerCase());
  if (whole) return label.replace(/[A-Z0-9]+/g, word).replace(/^./, (c) => c.toUpperCase());
  return label.replace(/\b[A-Z]{4,}\b/g, word);
}
