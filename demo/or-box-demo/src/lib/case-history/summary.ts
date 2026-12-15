import type { Entry } from "./facts";
import type { SummaryParts } from "./grounding";

/** The order the own facts are told in: what was done, what mattered, where the patient is now. */
const DONE = ["operation-name", "anaesthesia-type", "time-table"];
const MATTERED = ["ebl", "f-ot-ebl", "rbc", "risk-map", "risk-hr", "risk-sas", "risk-band", "risk-icu", "risk-icu-planned", "risk-child"];
const NOW = ["now-discharged", "now-place", "now-left", "now-result"];

/** One own fact as a sentence: its name and its value. The "now" facts are whole sentences already. */
export const factText = (entry: Pick<Entry, "id" | "label" | "text">) => (entry.id.startsWith("now-") || entry.id.startsWith("todo-") || entry.id === "risk-child" || !entry.label ? entry.text : `${entry.label}: ${entry.text}`);

/** The facts the model reads: our own sentences from structured fields only. Text written in the record or said in the room is never part of the summary. */
export const summaryFacts = (entries: Entry[]): Entry[] => {
  const order = [...DONE, ...MATTERED, ...NOW];
  return entries.filter((entry) => entry.own && !entry.id.startsWith("todo-") && order.some((id) => id === entry.id || entry.id.startsWith("course-"))).sort((a, b) => {
    const rank = (entry: Entry) => { const i = order.indexOf(entry.id); return i === -1 ? order.length : i; };
    return rank(a) - rank(b) || a.sort - b.sort;
  });
};

/**
 * The same three parts, built by rule from the own facts when the model is not reachable or its text broke a rule.
 * Each sentence is one fact in sentence case: nothing is added, nothing is taken from the written record. At most six sentences in all (3, 2, 1).
 */
export function ruleParts(entries: Entry[]): SummaryParts {
  const pick = (ids: string[], limit: number) => ids.flatMap((id) => entries.filter((entry) => entry.own && entry.id === id)).slice(0, limit).map(factText);
  const done = pick(DONE, 3).join(" ");
  const mattered = pick(MATTERED, 2).join(" ");
  const now = pick(NOW, 1).join(" ");
  return { ...(done ? { done } : {}), ...(mattered ? { mattered } : {}), ...(now ? { now } : {}) };
}
