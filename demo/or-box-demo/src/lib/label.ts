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

/** A numeric device code in brackets: "(150038)". Never shown; the alarm lane keeps it for the hover title only. */
const CODE_IN_BRACKETS = /\s*\(\d{3,}\)/g;
/** The device-code range the alarm labels carry: six digits starting 1 (IEEE 11073 alarm codes are 15xxxx). A clinical value such as "(500) mL" is not one. */
const DEVICE_CODE_RANGE = /^1\d{5}$/;
/**
 * A label that carries a bare numeric code, "NIBP high (150038)" or "150038", is shown without it ("NIBP high alarm");
 * the code goes to the hover title. A label that is only a code reads "Alarm".
 */
export function alarmLabel(name: string, suffix = "alarm"): { label: string; code?: string } {
  const text = name.replace(/^MDC_EVT_/, "").replace(/_/g, " ").trim();
  const match = /^(.*?)\s*(?:\((\d{3,})\)|\b(\d{4,}))$/.exec(text);
  const named = (base: string) => (suffix && !/\balarm$/i.test(base) ? `${base} ${suffix}` : base);
  if (!match) return { label: named(text) };
  const base = match[1].trim();
  return { label: base ? named(base) : "Alarm", code: match[2] ?? match[3] };
}

/**
 * Pack prose that names an alarm ("NIBP high (150038) alarm, medium priority") loses the bracketed code, as the alarm lane's label does.
 * Text that is not about an alarm loses a bracketed number only when it is in the device-code range: "Blood loss (500) mL" keeps its number.
 */
export function alarmProse<T>(text: T): T {
  if (typeof text !== "string") return text;
  const alarm = /\balarms?\b/i.test(text);
  return text.replace(CODE_IN_BRACKETS, (match) => (alarm || DEVICE_CODE_RANGE.test(match.replace(/\D/g, "")) ? "" : match)) as T;
}

/** alarmProse over every string of a parsed JSON value. */
export function alarmProseDeep<T>(value: T): T {
  if (typeof value === "string") return alarmProse(value);
  if (Array.isArray(value)) return value.map((item) => alarmProseDeep(item)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, alarmProseDeep(item)])) as T;
  return value;
}
