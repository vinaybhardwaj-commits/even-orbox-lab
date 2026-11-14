// Rules for every summary the model writes (Handover and Case history). Pure: no node imports, so the surface can use it too.

/** The version of the code and of the rules that wrote a stored summary. A stored summary of another version is never used. */
export const SUMMARY_CODE = "three-fix5";
export const SUMMARY_RULES = 5;
/** A summary is one to six sentences. */
export const MIN_SENTENCES = 1;
export const MAX_SUMMARY_SENTENCES = 6;
export const MAX_WORDS = 20;

export const HEDGE = /\b(?:may|might|possibly|perhaps|consider(?:ed|ing)?|appears?|suggests?|seems?|likely|probably)\b/i;
/** The two figures that are always named as what they are. */
export const MAP_PHRASE = "(5-minute median)";
const BAD_TOKEN = /\b(?:null|undefined|NaN|nan)\b|[{}[\]]|"\s*:|\\n/;
const ISO_STAMP = /\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}:\d{2}|T\d{2}:\d{2}/;
const ZERO = /(?<![\d.,:])0(?![\d.,:])|\bzero\b|\bnil\b/i;
const BARE_RATE = /\b(?<!ventilator |ventilation |heart |respiratory |pulse |breathing )rate\b/i;
const SHORT_RATE = /\b(?:HR|RR|VR)\b/;
const PASSIVE = /\b(?:was|were|been|being|is|are|be)\s+(?:\w+ly\s+)?(?:\w{3,}ed|done|given|taken|made|written|seen|shown|held|kept|sent|put|run|begun|broken|chosen|drawn|driven|known)\b/i;

/** Number tokens of a text: clock times ("19:22") whole, other numbers with their thousands commas removed. */
export function numbersOf(value: string): string[] {
  const times = value.match(/\b\d{1,2}:\d{2}\b/g) ?? [];
  const rest = value.replace(/\b\d{1,2}:\d{2}\b/g, " ");
  const plain = (rest.match(/\d+(?:[.,]\d+)*/g) ?? []).map((item) => item.replace(/,(?=\d{3}\b)/g, "").replace(/\.0+$/, "").replace(/^0+(?=\d)/, ""));
  return [...times, ...plain];
}

/** Sentences of a text, markdown marks removed. */
export const sentencesOf = (raw: string): string[] => raw.replace(/[*_`#>]/g, "").split(/(?<=[.!?])\s+/).map((item) => item.trim()).filter(Boolean);

const wordsOf = (sentence: string) => sentence.split(/\s+/).filter(Boolean);
const proper = (sentence: string) => { const text = sentence.trim().replace(/[,;:\s]+$/, ""); return /[.!?]$/.test(text) ? text : `${text}.`; };

/** A sentence of 20 words or fewer; a longer one is cut at its semicolons and its ", and" / ", while" joints when every piece is a sentence of 4 to 20 words; else it is dropped. */
export function shorten(sentence: string): string[] {
  if (wordsOf(sentence).length <= MAX_WORDS) return [sentence];
  const pieces = sentence.replace(/[.!?]+$/, "").split(/;\s+|,\s+(?:and|while|but)\s+|\s+—\s+/).map((item) => item.trim()).filter(Boolean);
  if (pieces.length < 2) return [];
  const cut = pieces.map((piece) => proper(piece.charAt(0).toUpperCase() + piece.slice(1)));
  return cut.every((piece) => { const n = wordsOf(piece).length; return n >= 4 && n <= MAX_WORDS; }) ? cut : [];
}

/** The own names of the two lowest figures, always with what they are. */
export function nameFigures(sentence: string): string {
  // "Lowest" opens a sentence; inside a sentence it is "lowest", and the heart rate is never capitalised.
  return sentence.replace(/\b(lowest) (MAP|heart rate)(?!\s*\(5-minute median\))/gi, (_m, word: string, figure: string, offset: number) => `${offset === 0 ? "Lowest" : word.toLowerCase()} ${/^map$/i.test(figure) ? "MAP" : "heart rate"} ${MAP_PHRASE}`)
    .replace(/\b(lowest) (MAP|heart rate) (\(5-minute median\))/gi, (_m, word: string, figure: string, phrase: string, offset: number) => `${offset === 0 ? "Lowest" : word.toLowerCase()} ${/^map$/i.test(figure) ? "MAP" : "heart rate"} ${phrase}`);
}

/** Why a sentence is not shown, or null when it can be. `allowed` holds the number tokens of the facts it was written from. */
export function sentenceFault(sentence: string, allowed: ReadonlySet<string>): string | null {
  const words = wordsOf(sentence).filter((word) => /[A-Za-z]{2,}/.test(word));
  if (words.length < 3) return "not a sentence";
  if (BAD_TOKEN.test(sentence)) return "code or null";
  if (HEDGE.test(sentence)) return "hedge word";
  if (ISO_STAMP.test(sentence)) return "stamp";
  if (BARE_RATE.test(sentence) || SHORT_RATE.test(sentence)) return "rate not in full";
  if (/\b(?:Apgar|SAS)\b/i.test(sentence) && /\bICU\b/.test(sentence)) return "ICU chance tied to the score";
  if (PASSIVE.test(sentence)) return "passive";
  const bare = sentence.replace(/\(5-minute median\)/gi, " ").replace(/\b5-minute\b/gi, " ");
  if (ZERO.test(bare)) return "zero";
  const loose = numbersOf(bare).find((token) => !allowed.has(token));
  return loose === undefined ? null : `figure ${loose}`;
}

/** The sentences of a model text that may show: tidy, short, from the facts. Empty when the text is JSON, null or no sentence. */
export function checkedSentences(raw: string, factsText: string, limit = MAX_SUMMARY_SENTENCES): string[] {
  const text = raw.trim();
  if (!text || /^[{[]/.test(text) || /"(?:answer|sources)"\s*:/.test(text)) return [];
  const allowed = new Set(numbersOf(factsText));
  const kept = sentencesOf(text).flatMap(shorten).map(nameFigures).filter((sentence) => sentenceFault(sentence, allowed) === null);
  return kept.slice(0, limit);
}

/** A stored or received summary is words only: one to six sentences, none a code, none null, none empty. */
export function isSummaryText(sentences: unknown): sentences is string[] {
  if (!Array.isArray(sentences) || sentences.length < MIN_SENTENCES || sentences.length > MAX_SUMMARY_SENTENCES) return false;
  if (!sentences.every((item) => typeof item === "string" && /[A-Za-z]{2,}/.test(item) && !BAD_TOKEN.test(item))) return false;
  return wordsOf(sentences.join(" ")).filter((word) => /[A-Za-z]{2,}/.test(word)).length >= 3;
}
