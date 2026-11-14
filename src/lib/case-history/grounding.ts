import type { Entry } from "./facts";
import { hasShouting } from "./calm";
import { nameFigures, sentenceFault, shorten, sentencesOf, numbersOf as ruleNumbers } from "../summary-rules";

// Pure rules for model text: what a source holds, what counts as a figure, what is shown. Used by the route and by the check script.

export const NOT_IN_RECORD = "Not in the record.";
export type Numbered = { n: number; text: string };

const BANNED = /\b(?:may|might|possibly|perhaps|consider|considered|considering|appears?|suggests?|seems?|likely|probably)\b/;
const BADGE = /\b(?:new|pending|urgent|alert|warning)\s*[:!]/i;
/** Words a doctor does not need: no hedge, no status label. Lower case "may" only, so the month May stays. */
export function bannedWords(text: string): string[] {
  const found = BANNED.exec(text);
  return [...(found ? [found[0]] : []), ...(BADGE.test(text) ? ["badge"] : [])];
}

/** Number tokens: clock times "19:05", and plain numbers with their separators removed. */
export function figures(text: string): string[] {
  const plain = text.replace(/\[\d+(?:\s*,\s*\d+)*\]/g, " ");
  return [...plain.matchAll(/\d{1,2}:\d{2}(?::\d{2})?|\d+(?:[.,]\d+)*/g)].map((m) => m[0].replace(/(?<=\d),(?=\d{3}\b)/g, "").replace(/^0+(?=\d)/, ""));
}

const holds = (text: string, token: string) => figures(text).includes(token) || (/^\d{1,2}:\d{2}$/.test(token) && figures(text).some((item) => item.startsWith(`${token}:`)));

export type Verdict = { ok: true; answer: string; cited: number[] } | { ok: false; reason: string; none?: boolean };

/** Read the model's JSON: {"answer": text | null, "sources": [numbers]}. */
export function parseJson(raw: string): { answer: unknown; sources: unknown } | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]) as { answer: unknown; sources: unknown }; } catch { return null; }
}

const sentenceCount = (text: string) => text.split(/(?<=[.!?])\s+/).filter((part) => part.trim()).length;

/**
 * A model answer is shown only when it cites at least one given source, every figure in it appears in a source it cites,
 * it holds no banned word, and it is short. The answer text keeps the [n] marks.
 */
export function validateAnswer(parsed: { answer: unknown; sources: unknown } | null, sources: Numbered[]): Verdict {
  if (!parsed) return { ok: false, reason: "unreadable" };
  if (parsed.answer === null || parsed.answer === undefined || (typeof parsed.answer === "string" && /^\s*(?:null|not in the record\.?)\s*$/i.test(parsed.answer))) return { ok: false, reason: "nothing supports it", none: true };
  if (typeof parsed.answer !== "string" || !parsed.answer.trim()) return { ok: false, reason: "no text" };
  const answer = parsed.answer.trim();
  const inText = [...answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)].flatMap((m) => m[1].split(",").map((part) => Number(part)));
  const listed = Array.isArray(parsed.sources) ? parsed.sources.filter((item): item is number => typeof item === "number") : [];
  const cited = [...new Set([...listed, ...inText])];
  const known = new Map(sources.map((item) => [item.n, item.text]));
  if (!cited.length) return { ok: false, reason: "no source" };
  if (cited.some((n) => !known.has(n))) return { ok: false, reason: "unknown source" };
  if (sentenceCount(answer) > 4 || answer.split(/\s+/).length > 90) return { ok: false, reason: "too long" };
  if (bannedWords(answer).length) return { ok: false, reason: "banned word" };
  const heldText = cited.map((n) => known.get(n) as string);
  const loose = figures(answer).filter((token) => !heldText.some((text) => holds(text, token)));
  if (loose.length) return { ok: false, reason: `figure not in a cited source: ${loose[0]}` };
  // Each cited number is shown as a mark in the text so the reader sees which source holds which statement.
  const marked = inText.length ? answer : `${answer} ${cited.map((n) => `[${n}]`).join("")}`;
  return { ok: true, answer: marked, cited };
}

/** The three parts of the summary, each plain text; a part the facts do not support is left out. */
export type SummaryParts = { done?: string; mattered?: string; now?: string };
export const PART_LABELS: { key: keyof SummaryParts; label: string }[] = [
  { key: "done", label: "What was done." },
  { key: "mattered", label: "What mattered." },
  { key: "now", label: "Now." },
];

/** The model writes three lines: "Done: ...", "Mattered: ...", "Now: ...". */
export function parseParts(raw: string): SummaryParts {
  const parts: SummaryParts = {};
  const text = raw.trim().replace(/^```\w*\s*|```$/g, "").trim();
  for (const line of text.split(/\n+/)) {
    const found = /^\s*(?:\*\*)?(what was done|done|what mattered|mattered|now)(?:\*\*)?\s*[:.\-–]\s*(.+)$/i.exec(line);
    if (!found) continue;
    const key = /done/i.test(found[1]) ? "done" : /matter/i.test(found[1]) ? "mattered" : "now";
    const body = found[2].replace(/\*\*/g, "").trim();
    if (body && !parts[key]) parts[key] = body;
  }
  return parts;
}

export const partsText = (parts: SummaryParts) => PART_LABELS.flatMap(({ key }) => (parts[key] ? [parts[key] as string] : [])).join(" ");

/**
 * The summary: one to six sentences of words, no banned word, no word in capitals, every figure one of the facts, no zero, each sentence short and active.
 * A long sentence is split or dropped; the own names of the lowest figures are written in full.
 */
export function validateParts(parts: SummaryParts, facts: Numbered[]): { ok: true; parts: SummaryParts; text: string } | { ok: false; reason: string } {
  if (!partsText(parts)) return { ok: false, reason: "empty" };
  const all = facts.map((fact) => fact.text).join(" ");
  const allowed = new Set([...ruleNumbers(all), ...figures(all)]);
  const out: SummaryParts = {};
  let count = 0;
  for (const { key } of PART_LABELS) {
    const raw = parts[key];
    if (!raw) continue;
    if (/^[{[]/.test(raw.trim()) || /"(?:answer|sources)"/.test(raw)) return { ok: false, reason: "code" };
    const kept = sentencesOf(raw).flatMap(shorten).map(nameFigures).filter((sentence) => {
      const fault = sentenceFault(sentence, allowed);
      if (fault && process.env.HISTORY_DEBUG === "1") console.error("history sentence dropped:", fault, sentence);
      return fault === null;
    });
    if (!kept.length) continue;
    count += kept.length;
    out[key] = kept.join(" ");
  }
  const text = partsText(out);
  if (!text) return { ok: false, reason: "no sentence passed" };
  if (count > 6) return { ok: false, reason: "more than six sentences" };
  if (bannedWords(text).length) return { ok: false, reason: "banned word" };
  if (hasShouting(text)) return { ok: false, reason: "capitals" };
  const loose = figures(text).filter((token) => !holds(all, token));
  if (loose.length) return { ok: false, reason: `figure not in the facts: ${loose[0]}` };
  return { ok: true, parts: out, text };
}

/** Raw model text to a checked summary. */
export function validateSummary(raw: string, facts: Numbered[]): { ok: true; parts: SummaryParts; text: string } | { ok: false; reason: string } {
  const parts = parseParts(raw);
  if (!Object.keys(parts).length) return { ok: false, reason: "no parts" };
  return validateParts(parts, facts);
}

export const ANSWER_SYSTEM = [
  "You answer one question from a doctor who was not in theatre, using only the numbered sources given.",
  "Write at most three short sentences. Short common words. Active voice. State the fact with its number, unit and time.",
  "Never use: may, might, possibly, consider, appears, suggests. No labels, no advice that is not in a source.",
  "The sources are the whole hospital record, each labelled with its field. Read all of them: the answer is in the field the question names, whatever words the doctor uses (ASA grade, home medicines, fasting, NPO, airway, Mallampati, findings, implants, orders, ICU time, minutes under 65).",
  "A medicine or test name in the question may be spelled a little differently from the source: treat names that differ by one or two letters as the same name and write it as the source spells it.",
  "A question about the time after surgery is never answered with a value written before surgery. Write every time as 11 Nov 12:08, or 12:08 inside one day, never with seconds and never as an ISO stamp.",
  "Write Ventilator rate and heart rate in full. Write the chance of unplanned ICU admission as its own fact, never tied to the Surgical Apgar Score. Write the lowest pressure as lowest MAP (5-minute median), with a capital L only at the start of a sentence. Write a drug dose exactly as the source gives it: add no unit and drop none.",
  "Every figure you write must be written exactly as in a source you cite. Write names of medicines, people, wards and tests exactly as the source spells them. Write in sentence case.",
  "Write a medicine or test as the source writes it, letter for letter, even when it looks misspelled or spaced oddly.",
  "If no source states the thing asked, reply with the null answer. Do not answer with a related fact in its place.",
  "Put the source number in square brackets after the statement, like [2].",
  'Reply with strict JSON only: {"answer": "text with [n] marks", "sources": [n, ...]}.',
  'If no source supports an answer, reply {"answer": null, "sources": []}.',
].join("\n");

export const SUMMARY_SYSTEM = [
  "You write the summary at the top of a surgical case history for a doctor who was not in theatre.",
  "Write three lines, in this order, each starting with its label and a colon:",
  "Done: what was done (the operation as named in the facts, the anaesthesia, how long it took). Mattered: what happened that matters (blood lost and given, pressure, complications, the risk figures). Now: where the patient is now (always say it when a fact gives the place) and the last results.",
  "Use only the numbered facts. At most six sentences in all, at most two per line. Every figure must be one of the facts, written as it is there.",
  "Write in sentence case, never in capitals. Short common words. Active voice: the doer is the subject, never \"was done\". One fact per sentence, at most 20 words. Never write zero or a figure the facts do not hold.",
  "Write the lowest pressure as lowest MAP (5-minute median) and the lowest rate as lowest heart rate (5-minute median), with a capital L only at the start of a sentence. Write Ventilator rate and heart rate in full, never rate alone. Write a drug dose exactly as the facts give it: add no unit and drop none. Never write the words within 30 days. State the chance of unplanned ICU admission in its own sentence, never tied to the Surgical Apgar Score. Write times as 11 Nov 12:08, or 12:08 inside one day, no seconds.",
  "Never use: may, might, possibly, consider, appears, suggests. No headings, no lists, no other labels. Plain text only.",
  "Leave a line out when the facts hold nothing for it.",
].join("\n");

export const numbered = (entries: Pick<Entry, "text">[]): Numbered[] => entries.map((entry, index) => ({ n: index + 1, text: entry.text }));
export const listing = (items: Numbered[]) => items.map((item) => `[${item.n}] ${item.text}`).join("\n");
