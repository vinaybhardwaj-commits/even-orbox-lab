import { V2_SECTIONS, type V2Key } from "@/lib/op-note/sections";
import { isFiller } from "./extras";
import { SPEECH_LEAD } from "./relevance";

// Sorting what the surgeon says to the agent (Surgeon note v2, P3, spec 5). In this order: filler, a command (listed phrases, by code), then one model call for the rest.
// Pure functions only: the route supplies the model call. The model sorts and names a section; code checks that every fact is made of the surgeon's own words and places it.

// ---- Commands ----------------------------------------------------------------------------------------------------------

export type Command =
  | { cmd: "sign" }
  | { cmd: "read_note" }
  | { cmd: "read"; sections: V2Key[] }
  | { cmd: "undo" }
  | { cmd: "missing" }
  | { cmd: "stop" };

/** Lower case, no punctuation, one space, hyphens read as spaces ("Post-operative" and "post operative" are the same). */
export const plain = (text: string) => text.toLowerCase().replace(/[’]/g, "'").replace(/[-–—]/g, " ").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

const SIGN = new Set(["sign", "sign the note", "sign note", "sign it", "sign this", "sign off", "sign the note now"]);
const READ_NOTE = new Set(["read me the note", "read the note", "read me the whole note", "read back the note", "read me back the note", "read me the full note", "read me my note", "read back the whole note"]);
const UNDO = new Set(["undo", "undo that", "undo it", "undo the last", "undo last", "undo the last change", "undo last change", "undo the last one"]);
const MISSING = new Set(["what's missing", "what is missing", "whats missing", "what's still missing", "what is still missing", "what else is missing", "what's left", "what is left", "what's missing now", "what is missing now", "what do i still need to add"]);
const STOP = new Set(["stop", "stop listening", "stop recording", "stop talking"]);

/** What the surgeon calls a section, by the words of its title or a common alias (plain form). One alias may name two sections. */
const ALIASES: Record<string, V2Key[]> = {
  "procedure": ["procedure"], "procedure performed": ["procedure"], "operation": ["procedure"], "the operation": ["procedure"],
  "team": ["team"], "team and anaesthesia": ["team"], "anaesthesia": ["team"], "anesthesia": ["team"], "surgeon": ["team"], "assistant": ["team"], "anaesthetist": ["team"],
  "times": ["times"], "date and times": ["times"], "time": ["times"], "timings": ["times"],
  "pre operative diagnosis": ["preop_dx"], "preoperative diagnosis": ["preop_dx"], "pre op diagnosis": ["preop_dx"], "preop diagnosis": ["preop_dx"], "pre op dx": ["preop_dx"],
  "post operative diagnosis": ["postop_dx"], "postoperative diagnosis": ["postop_dx"], "post op diagnosis": ["postop_dx"], "postop diagnosis": ["postop_dx"], "post op dx": ["postop_dx"],
  "diagnosis": ["preop_dx", "postop_dx"], "diagnoses": ["preop_dx", "postop_dx"],
  "incision and approach": ["approach"], "approach": ["approach"], "incision": ["approach"],
  "findings": ["findings"], "finding": ["findings"], "operative findings": ["findings"],
  "steps": ["steps"], "operative steps": ["steps"], "operative details": ["steps"], "details": ["steps"],
  "extra procedures": ["extra"], "extra procedure": ["extra"],
  "specimens and tissue removed": ["specimens"], "specimens": ["specimens"], "specimen": ["specimens"], "tissue removed": ["specimens"],
  "implants": ["implants"], "implant": ["implants"], "prostheses": ["implants"],
  "closure and counts": ["closure"], "closure": ["closure"], "counts": ["closure"], "count": ["closure"],
  "drains": ["drains"], "drain": ["drains"],
  "blood loss and blood given": ["blood"], "blood loss": ["blood"], "blood": ["blood"], "blood given": ["blood"], "ebl": ["blood"],
  "complications": ["complications"], "complication": ["complications"],
  "antibiotic and thromboprophylaxis": ["prophylaxis"], "antibiotic": ["prophylaxis"], "antibiotics": ["prophylaxis"], "prophylaxis": ["prophylaxis"], "thromboprophylaxis": ["prophylaxis"],
  "post operative instructions": ["postop"], "postoperative instructions": ["postop"], "post op instructions": ["postop"], "instructions": ["postop"], "post op plan": ["postop"], "post op orders": ["postop"], "post operative plan": ["postop"], "plan": ["postop"],
  "signature": ["signature"],
};

/** The words before and after a command that do not change it ("okay, sign the note please"). */
const strip = (text: string) => plain(text.replace(SPEECH_LEAD, "")).replace(/^(?:please|can you|could you|just)\s+/, "").replace(/\s+(?:please|now|thanks|thank you)$/, "").trim();

/** The command the whole utterance is, or null. Listed phrases only: a longer sentence that merely holds one of the words is not a command. */
export function commandOf(text: string): Command | null {
  const said = strip(text);
  if (!said) return null;
  if (SIGN.has(said)) return { cmd: "sign" };
  if (READ_NOTE.has(said)) return { cmd: "read_note" };
  if (UNDO.has(said)) return { cmd: "undo" };
  if (MISSING.has(said)) return { cmd: "missing" };
  if (STOP.has(said)) return { cmd: "stop" };
  const read = /^(?:read me|read back|read out|read|tell me|say)\s+(?:back\s+)?(?:the\s+|my\s+)?(.+)$/.exec(said);
  if (read && /^(?:read me|read back|read out|read)/.test(said)) {
    const sections = ALIASES[read[1].replace(/^(?:section|lines?)\s+(?:of\s+)?/, "").trim()];
    if (sections) return { cmd: "read", sections };
  }
  return null;
}

/** Filler or a stall: nothing changes and nothing is stored ("one second", "wait", "hmm", "okay"). */
export const isStallOrFiller = (text: string) => isFiller(text);

// ---- The missing-items pass --------------------------------------------------------------------------------------------

/** The question of a required section still empty (spec 5: "Findings are not recorded. What did you find?"). */
export const MISSING_ASK: Partial<Record<V2Key, string>> = {
  procedure: "The procedure is not recorded. What was done?",
  team: "The surgeon is not recorded. Who was the surgeon?",
  postop_dx: "The post-operative diagnosis is not recorded. What is it?",
  findings: "Findings are not recorded. What did you find?",
  specimens: "Specimens are not recorded. Was any tissue sent?",
  blood: "Blood loss is not recorded. What was it?",
  complications: "Complications are not recorded. Were there any?",
};

/** The words of a question that name a section the note can answer from its own lines (Y5), in plain form with a space on each side. */
export const QUESTION_SECTIONS: [RegExp, V2Key][] = [
  [/\s(?:blood loss|ebl|bleeding|blood)\s/, "blood"],
  [/\s(?:anaesthetists?|anesthetists?|anaesthesia|anesthesia|surgeons?|assistants?|assisted|assisting|assist|operated|operating)\s/, "team"],
  [/\s(?:antibiotics?|prophylaxis)\s/, "prophylaxis"],
  [/\s(?:drains?)\s/, "drains"],
  [/\s(?:implants?)\s/, "implants"],
  [/\s(?:findings?)\s/, "findings"],
  [/\s(?:complications?)\s/, "complications"],
  [/\s(?:times|timings)\s/, "times"],
  [/\s(?:procedure)\s/, "procedure"],
  [/\s(?:specimens?)\s/, "specimens"],
];

/** The people of a question about the team: the role asked and the prefix its line carries in the note. "assisted", "assistant" and "assisting" are all the assistant. */
export const TEAM_ROLES: [RegExp, RegExp][] = [
  [/\s(?:surgeons?|operated|operating)\s/, /^\s*(?:operating\s+)?surgeons?\b/i],
  [/\s(?:assisted|assistants?|assisting|assist)\s/, /^\s*assistants?\b/i],
  [/\s(?:anaesthetists?|anesthetists?|gave anaesthesia|gave anesthesia|anaesthesia|anesthesia)\s/, /^\s*an(?:a)?esthe(?:tists?|sia)\b/i],
];

const QUESTION_WORD = /^(?:what|who|whom|whose|which|when|where|why|how|was|were|did|do|does|is|are|has|have|had|can|could|kya|kaun|kaunsa|kaunsi|kitna|kitni|kitne|kab|kahan|kisne|tell me|show me)\b/i;

/** True when the whole utterance is one question and no fact: one sentence that ends in "?" (with no comma, or opening with a question word). Only a line that ends in "?" skips the sort (Z2); every other line is sorted, whatever its first word. */
export function isQuestionOnly(text: string): boolean {
  const said = text.replace(/\s+/g, " ").trim();
  if (!said || !/\?$/.test(said) || /[.!?]\s+\S/.test(said.replace(/\?$/, ""))) return false;
  return QUESTION_WORD.test(plain(said)) || !/,/.test(said);
}

/** A bare "none" for a section that allows it ("None.", "No.", "Nil", "Nothing"): the answer to a missing-item question about specimens, implants, drains or complications. */
export const isBareNone = (text: string) => /^(?:no|none|nil|nothing|nahi|nahin|negative|no thanks)$/.test(plain(text));

// ---- The model call ------------------------------------------------------------------------------------------------------

export type Fact = { text: string; section: V2Key; mode: "add" | "replace"; /** The id of the note line a correction replaces (checked against the section by code). */ corrects?: string };
export type Sorted =
  | { kind: "question" }
  | { kind: "other" }
  | { kind: "dictation"; facts: Fact[]; rejected: string[]; /** Numbers of the utterance no fact holds (the model left them out). */ missing?: string[]; /** A question the surgeon asked inside the dictation, in their words. */ question?: string };

/** The sections the surgeon can dictate into: all but the signature. */
export const DICTATABLE = V2_SECTIONS.filter((section) => section.key !== "signature");
const KEYS = new Set<string>(DICTATABLE.map((section) => section.key));

export const SORT_SYSTEM = [
  "You sort one thing a surgeon said or typed to the note agent while an operative note is being written. Return JSON only: {\"kind\":\"question\"|\"dictation\"|\"other\",\"facts\":[{\"text\":\"...\",\"section\":\"<key>\",\"mode\":\"add\"|\"replace\",\"corrects\":\"<line id>\"}],\"question\":\"...\"}. No other text.",
  "kind question: the surgeon asks the record something (\"what was the blood loss?\", \"who assisted?\", \"was an antibiotic given?\"). facts is empty.",
  "kind dictation: the surgeon states facts for the note. Split them into one fact per item and give each the section it belongs to.",
  "kind other: anything else: chat, an order to staff (\"suction please\"), a remark about the talk, words that state no fact about this operation. facts is empty.",
  "What each section holds: procedure: the operation done. team: surgeon, assistant, anaesthetist, anaesthesia type. times: clock times of day only (in theatre, incision, closure); a duration (tourniquet time, operating time in minutes) goes to the section of the thing timed (tourniquet time: steps). preop_dx and postop_dx: the diagnoses. approach: incision, position, side, ports, access. findings: what was seen or found. steps: what was done in the operation (dissection, clipping, critical view of safety achieved, haemostasis, washing). extra: an extra procedure and why. specimens: tissue removed or sent. implants: implants, prostheses, cement, sizes. closure: sutures, layers closed, counts, dressings. drains: a drain, tube or pack left in, with its site and size. blood: blood loss, blood and fluids given. complications: complications. prophylaxis: antibiotic, tranexamic acid, thromboprophylaxis. postop: orders and instructions for after the operation.",
  "Each fact's text is made only of the surgeon's own words: copy them with every detail (each number, size, side, name and unit), trim the lead-in and any label (\"Findings:\"), do not reword, do not add a word or a fact that was not said, do not use the note's existing lines as a source.",
  "A dictation may also hold a question (\"Haemostasis achieved. What was the blood loss?\"): put the facts in facts and the question, in the surgeon's words, in question. Without a question leave question out.",
  "A correction opens with a word such as actually, correction, sorry, I meant, make that, or says not X but Y or not 14. The fact then has mode replace and corrects: the id of the note line it corrects, taken from the lines given with their ids (leave corrects out when no line fits). Its text states the corrected fact in the surgeon's own words only, without the old value (\"16 French drain\" for \"the drain is 16 French not 14\"); a bare figure stays bare (\"400\").",
  "section is one of the keys given. mode replace only when the fact corrects or restates a value the note already holds for that section (a blood-loss figure, a single value such as the procedure, a diagnosis or a time, a plain \"None.\" or \"No drain.\" line, or a line of the same kind as one the section holds: \"the drain is 16 French\" after \"a 14 French drain placed\"); then give corrects, the id of that line. Otherwise add.",
  "Section postop holds only orders and instructions for after the operation (\"antibiotics for three days\", \"nil by mouth\"). What was done by the end of the operation (extubated, woken, shifted, counts correct, dressing applied) is a step or a closure fact, not postop.",
  "A reply to a question the agent has just asked (given as \"asked\") is for that section when it states something that fits it, including \"none\".",
  "Replies may be in English, Hindi or mixed; keep the words as said. Write the JSON once, with no remark before or after it.",
].join("\n");

/** The prompt of one utterance: the section keys and titles, the lines the note holds per section (text only), the question just asked (if any) and the utterance. */
export function sortPrompt(utterance: string, lines: Partial<Record<V2Key, { id: string; text: string }[]>>, asked: V2Key | null, pick: string | null = null): string {
  const sections = DICTATABLE.map((section) => ({ key: section.key, title: section.title, lines: (lines[section.key] ?? []).slice(0, 8).map((line) => ({ id: line.id, text: line.text.slice(0, 200) })) }));
  return JSON.stringify({ sections, ...(asked ? { asked: { key: asked, title: V2_SECTIONS.find((item) => item.key === asked)?.title } } : {}), ...(pick ? { open_pick: `The agent has asked the surgeon to choose a blood-loss figure: "${pick}" The reply may also hold other facts for the note; a blood-loss figure is a fact too. When the reply chooses one of the figures ("use 300", "go with 500"), give that choice as its own blood fact whose text is the figure as said, for example "300"; do not leave it out.` } : {}), utterance });
}

// ---- Checking the model's answer: a fact is made only of the utterance's own words -----------------------------------------

const STOPWORDS = new Set(["the", "and", "was", "were", "with", "for", "that", "this", "from", "have", "has", "had", "are", "been", "being", "its", "his", "her", "our", "their", "there", "then", "than", "into", "onto", "over", "under", "also", "just", "very", "some", "any", "all", "but", "who", "whom", "which", "what", "when", "where", "while", "did", "does", "done"]);
const stem = (word: string) => (word.length > 4 ? word.replace(/(?:ing|ed|es|s)$/, "") : word);
/** The content words of a text: letters and numbers of three characters or more (any number counts), without little words, lightly stemmed. */
export function contentWords(text: string): string[] {
  return (plain(text).match(/[a-z0-9']+/g) ?? []).map((word) => word.replace(/'s$/, "").replace(/'/g, "")).filter((word) => (word.length >= 3 || /^\d+$/.test(word)) && !STOPWORDS.has(word)).map(stem);
}
const near = (word: string, said: Set<string>, list: string[]) => said.has(word) || (word.length >= 5 && list.some((other) => other.length >= 5 && other.slice(0, 5) === word.slice(0, 5)));

/** True when every content word of the fact is in the utterance (or shares its first five letters with one: "extubated" and "extubation"). */
export function ownWords(fact: string, utterance: string): boolean {
  const list = contentWords(utterance);
  const said = new Set(list);
  const words = contentWords(fact);
  return words.length > 0 && words.every((word) => near(word, said, list));
}

const tidyFact = (text: string) => {
  const clean = text.replace(/\s+/g, " ").trim().replace(/^[\s,;:-]+/, "");
  const up = clean.replace(/^./, (c) => c.toUpperCase());
  return /[.!?]$/.test(up) ? up : `${up}.`;
};

/** The model's JSON as a sort, or null when it is not the JSON asked for (no verdict). Facts that are not the surgeon's own words, or name no section, are listed as rejected. */
/** Every balanced JSON value of the given kind ("{" or "[") in a text, parsed, in order. The model sometimes writes its answer, a remark ("Wait, ...") and the answer again. */
export function jsonValues(raw: string, open: "{" | "["): unknown[] {
  const close = open === "{" ? "}" : "]";
  const out: unknown[] = [];
  for (let at = raw.indexOf(open); at >= 0 && at < raw.length;) {
    let depth = 0;
    let inString = false;
    let end = -1;
    for (let index = at; index < raw.length; index += 1) {
      const char = raw[index];
      if (inString) { if (char === "\\") index += 1; else if (char === '"') inString = false; continue; }
      if (char === '"') inString = true;
      else if (char === open) depth += 1;
      else if (char === close && --depth === 0) { end = index; break; }
    }
    if (end < 0) break;
    try { out.push(JSON.parse(raw.slice(at, end + 1))); } catch { /* not JSON: skip this opening */ }
    at = raw.indexOf(open, end + 1);
  }
  return out;
}

export function parseSort(raw: string, utterance: string): Sorted | null {
  // The last complete answer in the text that names a kind.
  const value = (jsonValues(raw, "{") as { kind?: unknown; facts?: unknown; question?: unknown }[]).filter((item) => item && typeof item === "object" && typeof item.kind === "string").at(-1);
  if (!value) return null;
  if (value.kind === "other") return { kind: "other" };
  // A "question" that also carries facts is a dictation with a question inside it.
  if (value.kind === "question" && !(Array.isArray(value.facts) && value.facts.length)) return { kind: "question" };
  if ((value.kind !== "dictation" && value.kind !== "question") || !Array.isArray(value.facts)) return null;
  const facts: Fact[] = [];
  const rejected: string[] = [];
  for (const item of value.facts.slice(0, 8)) {
    const row = item as { text?: unknown; section?: unknown; mode?: unknown; corrects?: unknown };
    const text = typeof row?.text === "string" ? row.text.trim() : "";
    if (!text) continue;
    if (typeof row.section !== "string" || !KEYS.has(row.section) || text.length > 600 || !ownWords(text, utterance)) {
      rejected.push(text);
      continue;
    }
    // A duration (tourniquet time, minutes of operating) is not a clock time: it goes to the section of the thing timed, never to Times (Y7).
    const section = row.section === "times" && /\b\d+(?:\.\d+)?\s*(?:min(?:ute)?s?|hours?|hrs?)\b/i.test(text) && !/\b\d{1,2}[:.]\d{2}\b/.test(text) ? "steps" : row.section;
    facts.push({ text: tidyFact(text), section: section as V2Key, mode: row.mode === "replace" ? "replace" : "add", ...(typeof row.corrects === "string" && /^n\d{1,6}$/.test(row.corrects) ? { corrects: row.corrects } : {}) });
  }
  const said = typeof value.question === "string" ? value.question.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  const question = said || (value.kind === "question" ? utterance.replace(/\s+/g, " ").trim().slice(0, 300) : "");
  // A number the surgeon said that no fact carries (a size, a figure, a time) is a detail lost: the facts are kept and the words that held the number are kept under Not placed too.
  // (A figure the surgeon takes back, "not 14", is no detail to keep.)
  const gone = missingNumbers(utterance.replace(NOT_NUMBER, " "), facts.map((fact) => fact.text).join(" "));
  if (facts.length && gone.length) rejected.push(utterance);
  return { kind: "dictation", facts, rejected, ...(gone.length ? { missing: gone } : {}), ...(question ? { question } : {}) };
}

/** A figure the surgeon takes back ("not 14"). */
const NOT_NUMBER = /\bnot\s+\d+(?:[.,]\d+)?/gi;

/** The numbers of the utterance (digits) that the facts do not hold. */
export function missingNumbers(utterance: string, facts: string): string[] {
  const has = new Set(facts.match(/\d+(?:[.,]\d+)?/g) ?? []);
  return [...new Set(utterance.match(/\d+(?:[.,]\d+)?/g) ?? [])].filter((value) => !has.has(value));
}

/** The parts of an utterance (sentences and clauses) that carry the words of a rejected fact: kept in Not placed so nothing said is lost. The whole utterance when no part matches. */
export function clausesFor(utterance: string, rejected: string[]): string {
  const parts = utterance.split(/(?<=[.!?;])\s+|,\s+(?:and\s+)?|\s+and\s+(?=the\b|we\b|i\b|patient\b|it\b)/i).map((part) => part.trim()).filter(Boolean);
  if (parts.length <= 1) return utterance.trim();
  const keep = new Set<string>();
  for (const text of rejected) {
    const wanted = new Set(contentWords(text));
    let best: { part: string; hits: number } | null = null;
    for (const part of parts) {
      const hits = contentWords(part).filter((word) => wanted.has(word)).length;
      if (hits > (best?.hits ?? 0)) best = { part, hits };
    }
    if (!best) return utterance.trim();
    keep.add(best.part);
  }
  return [...keep].join(" ").trim() || utterance.trim();
}

/** A correction word at the start of a clause: "actually", "correction", "sorry" (not "sorry for the delay"), "no wait", "I meant", "make that". */
const LEAD = /^(?:actually|correction|sorry(?!\s+(?:for|about|to|i)\b)|no wait|i meant|make that)\b/i;

/** The words of a text that count as content for a correction check (figures and words of three letters or more). */
const keyWords = (text: string) => (plain(text).match(/[a-z0-9]+/g) ?? []).filter((word) => /^\d+$/.test(word) || (word.length >= 3 && !STOPWORDS.has(word)));

/**
 * Whether an utterance corrects what the note holds (Y3). A correction word counts only at the start of a clause: the first two words of the utterance, or after a comma or full stop.
 * Or the utterance says "not <old> but <new>", or "<new>, not <old>" / "<new> not <figure>", where <old> is a figure or word `held` (the lines the note holds in that section) already holds.
 */
export function isCorrection(utterance: string, held = ""): boolean {
  const clauses = utterance.split(/[,.;!?]+\s*/).map((part) => part.trim()).filter(Boolean);
  for (const [index, clause] of clauses.entries()) {
    if (LEAD.test(clause)) return true;
    // The first clause may open with one little word ("so sorry, ...", "okay actually ...").
    if (index === 0 && LEAD.test(clause.replace(/^\S+\s+/, ""))) return true;
  }
  const heldWords = new Set(keyWords(held));
  const holds = (old: string) => keyWords(old).some((word) => heldWords.has(word));
  const butForm = /\bnot\s+(.{1,40}?)\s+but\b/i.exec(utterance);
  if (butForm && holds(butForm[1])) return true;
  const figure = /\bnot\s+(?:an?\s+|the\s+)?(\d+(?:\.\d+)?)/i.exec(utterance);
  if (figure && holds(figure[1])) return true;
  const comma = /,\s*not\s+(?:an?\s+|the\s+)?([^,.;!?]{1,40})/i.exec(utterance);
  return Boolean(comma && holds(comma[1]));
}

/** Words that make a statement an addition, never a correction ("also a second drain", "one more thing"). */
const ADDITION = /\b(?:also|another|a second|second|one more|additionally|in addition|as well)\b/i;
/** A clause that is only a correction word ("Actually", "Sorry", "no wait"): it applies to the clause after it. */
const LONE_LEAD = /^(?:(?:so|okay|ok)\s+)?(?:actually|correction|sorry|no wait|i meant|make that)$/i;

/**
 * Whether the correction in an utterance is about this fact (v2p3f W1). Only the clauses that carry the fact's own words count: a correction word at the start of one of them (or alone just before them),
 * or "<new>, not <old>" / "not <old> but <new>" in them or beside them. A clause that says also, another, a second, one more, additionally, in addition or as well is an addition, never a correction.
 * Other facts of the same utterance are not touched by it.
 */
export function correctionFor(utterance: string, factText: string, held = "", factCount?: number): boolean {
  // Clauses end at a comma, a stop, or the joining words "and", "aur", "then", "also" (speech-to-text rarely writes the comma); the joining word is in neither clause. "not <old> but <new>" has none of them and stays one clause.
  const clauses = utterance.split(/,\s+|[;!?]+\s*|\.(?:\s+|$)|\s+(?:and|aur|then|also)\s+/i).map((part) => part.trim()).filter(Boolean);
  const wanted = new Set(contentWords(factText));
  const inFact = clauses.map((clause) => { const words = contentWords(clause.replace(/^(?:(?:so|okay|ok)\s+)?(?:actually|correction|sorry|no wait|i meant|make that)\b/i, "")); return words.length > 0 && words.filter((word) => wanted.has(word)).length * 2 >= words.length; });
  const first = inFact.indexOf(true);
  // No clause carries the fact's words (the model rephrased or translated it): the whole-utterance rule applies only when the utterance gave this one fact; with more facts it is added, never a replace (v2p3g V1).
  if (first < 0) return (factCount === 1 || bareFigureCorrection(utterance) !== null) && isCorrection(utterance, held) && !ADDITION.test(utterance);
  const last = inFact.lastIndexOf(true);
  const scope = clauses.slice(first, last + 1);
  if (first > 0 && (LONE_LEAD.test(clauses[first - 1]) || /^not\b/i.test(clauses[first - 1]))) scope.unshift(clauses[first - 1]);
  if (last + 1 < clauses.length && /^(?:not|but)\b/i.test(clauses[last + 1])) scope.push(clauses[last + 1]);
  if (ADDITION.test(scope.join(" "))) return false;
  return isCorrection(scope.join(", "), held);
}

/** "Actually 400." and the like: a correction that is a bare figure, with a unit or none. */
export function bareFigureCorrection(text: string): { n: number; unit: string | null } | null {
  const hit = /^\s*(?:actually|correction|sorry|i meant|make that|no wait)\b[\s,.:;-]*(?:it\s+(?:was|is)\s+|that\s+(?:was|is)\s+|(?:the\s+)?(?:blood\s+loss|figure|ebl)\s+(?:was|is)\s+)?(\d+(?:\.\d+)?)\s*(ml|mls|millilit(?:re|er)s?|cc|l|litres?|liters?)?\s*[.!]?\s*$/i.exec(text);
  return hit ? { n: Number(hit[1]), unit: hit[2]?.toLowerCase() ?? null } : null;
}

/** The agent's first line, spoken when Talk is pressed and shown in the agent bar in Type mode. No question is pending after it. */
export const OPENING_LINE = "The draft is ready. Tell me what to change, or ask what is missing.";
