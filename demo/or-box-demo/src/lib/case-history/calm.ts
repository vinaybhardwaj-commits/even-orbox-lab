// Hospital notes are often typed in capitals. On screen and in the model's facts they read as sentences.

/** Short forms that stay in capitals. */
const KEEP = new Set(["ICU", "ASA", "PAC", "OT", "MAP", "HR", "BP", "IV", "IM", "NPO", "SASA", "SAS", "CT", "MRI", "ECG", "ECHO", "CBC", "RFT", "LFT", "TSH", "RBS", "GCS", "POD", "PCT", "FESS", "CVP", "ENT", "LOC", "NS", "TT", "ATD", "BD", "TID", "OD", "HS", "PRN", "SOS", "STAT", "DNS", "PRBC", "GA", "TKR", "NABH", "EBL", "ETCO2", "SPO2", "USG", "OPD", "ICP", "CSF", "MMA", "CSD", "INR", "HB", "WBC", "BUN", "NIMHANS", "E4M6V5", "FFP", "CBD", "GB", "HPE", "ETT", "LMA", "NG", "NGT", "DVT", "LMWH", "ABG", "LA", "SA", "IPD", "MP", "NBM", "TXA", "CVS", "PACU", "PCM", "HDU", "SC"]);
const SPECIAL: Record<string, string> = { ETCO2: "EtCO2", SPO2: "SpO2", HB: "Hb" };

const shouts = (text: string) => {
  const letters = text.replace(/[^A-Za-z]/g, "");
  return letters.length >= 8 && letters.replace(/[^A-Z]/g, "").length / letters.length >= 0.6;
};

/** Words after which a Roman numeral stays in capitals ("ASA II", "Grade III", "stage IV"). */
const BEFORE_ROMAN = new Set(["ASA", "GRADE", "STAGE", "CLASS", "TYPE", "MALLAMPATI", "MP"]);
const ROMAN = /^(?:X{0,3})(?:IX|IV|V?I{0,3})$/;

const STOP = "\u0001";

/** Text typed in capitals becomes sentence case; other text is left as it is. A short form is found inside any run of letters and digits, so "MMA,LEFT" and "PRBC-2" keep it and their separators. */
export function calm(text: string): string {
  if (!shouts(text)) return text;
  let afterDr = false;
  let afterRoman = false;
  const word = (token: string, next: string | undefined, nextWord?: string): string => {
    const upper = token.toUpperCase();
    // "ASA II/III": a Roman numeral joined to the next token by "/" or "-" lets that one stay a numeral too.
    if (afterRoman && upper && ROMAN.test(upper) && token === upper) { afterRoman = next === "/" || next === "-"; return upper; }
    afterRoman = BEFORE_ROMAN.has(upper);
    if (upper === "WHO" && nextWord && /^(?:grade|classification)$/i.test(nextWord)) { afterDr = false; return upper; }
    if (KEEP.has(upper)) { afterDr = false; return SPECIAL[upper] ?? upper; }
    const lower = token.toLowerCase();
    const named = afterDr;
    afterDr = upper === "DR";
    return named ? lower.replace(/[a-z]/, (c) => c.toUpperCase()) : lower;
  };
  // A dotted run (T.T., B.P., I.V., I.C.U., A.G.) is tested as a whole: kept as typed when its letters form a short form or are 2 to 4 capital initials.
  const runs = text.split(/((?<![A-Za-z0-9])[A-Za-z](?:\.[A-Za-z])+\.?(?![A-Za-z0-9]))/);
  const words = runs.map((run, r) => {
    if (r % 2 === 1) {
      const letters = run.replace(/\./g, "");
      // The stop that ends a kept dotted run is set aside (STOP) so the capital rule below does not take it for the end of a sentence.
      if (KEEP.has(letters.toUpperCase()) || (letters.length >= 2 && letters.length <= 4 && letters === letters.toUpperCase())) { afterRoman = false; return run.replace(/\.$/, STOP); }
    }
    const parts = run.split(/([^A-Za-z0-9]+)/);
    return parts.map((part, index) => (index % 2 === 1 || !part ? part : word(part, parts[index + 1], parts[index + 2]))).join("");
  }).join("");
  const units = words.replace(/\b(\d+(?:\.\d+)?)\s*ml\b/gi, "$1 mL").replace(/\b(\d+(?:\.\d+)?)\s*(gm|mg|mcg|kg)\b/gi, (_m, n: string, u: string) => `${n} ${u.toLowerCase()}`);
  // Capital after a full stop, a line break or a colon that starts a line.
  return units.replace(/(^|[.!?]\s+|\n\s*)([a-z])/g, (_m, lead: string, c: string) => `${lead}${c.toUpperCase()}`).replaceAll(STOP, ".");
}

/** True when a text still holds a word of four or more capitals that is not a short form. */
export const hasShouting = (text: string) => (text.match(/\b[A-Z]{4,}\b/g) ?? []).some((word) => !KEEP.has(word));

/** The stems after "Mac" that take a capital (MacLeod, MacDonald ...). Any other Mac word (Macwan, Mackey, Macedo, Machado) is one word. */
const GAELIC_STEMS = new Set(["leod", "donald", "kenzie", "intyre", "pherson", "gregor", "kay", "lean", "millan", "neil", "arthur", "laren", "farlane", "dougall"]);

/** One name token in capitals as a name: a capital after "Mc", "Mac" (not Mach, Mack), a hyphen and "O'"; the whole name is in capitals, so the source's capital is always there. */
function nameWord(word: string): string {
  let out = word.toLowerCase().replace(/(^|[-'\u2019])([a-z])/g, (_m, lead: string, c: string) => `${lead}${c.toUpperCase()}`);
  if (/^Mc[a-z]/.test(out)) out = `Mc${out.charAt(2).toUpperCase()}${out.slice(3)}`;
  else if (/^Mac[a-z]/.test(out) && GAELIC_STEMS.has(out.slice(3).toLowerCase())) out = `Mac${out.charAt(3).toUpperCase()}${out.slice(4)}`;
  return out;
}

/** A person's name typed in capitals (a token with "/" or "." inside - initials, S/N, A.G. - stays as typed): "DR.ANIL SHARMA KS" becomes "Dr. Anil Sharma KS". A full stop at the end of a token is set aside first ("BHAGANAGARE." is a name). Names in mixed case stay as written. */
export function nameCase(name: string): string {
  if (/[a-z]/.test(name)) return name;
  return name.replace(/\bdr\.?\s*/i, "Dr. ").split(/\s+/).filter(Boolean).map((token) => {
    if (/^dr\.$/i.test(token)) return "Dr.";
    const stop = /\.+$/.exec(token)?.[0] ?? "";
    const word = stop ? token.slice(0, -stop.length) : token;
    if (/[\/.]/.test(word)) return token;
    return (word.length <= 2 ? word.toUpperCase() : nameWord(word)) + stop;
  }).join(" ");
}
