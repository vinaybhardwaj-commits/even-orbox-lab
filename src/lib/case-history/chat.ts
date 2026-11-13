import { routedAnswer } from "../assistant";
import type { CasePack, Citation } from "../case-types";
import type { RiskContext } from "../risk";
import type { Entry, History } from "./facts";
import { NOT_IN_RECORD, validateAnswer, type Numbered } from "./grounding";
import { retrieve } from "./retrieve";

/** The text the routes give when they hold no answer. */
const ROUTE_MISS = "Not in this record.";

export type CitedSource = { n: number; entry: Entry };
export type HistoryReply = {
  text: string;
  /** Theatre moments from the routes, clickable as before. */
  citations: Citation[];
  /** Numbered sources of a model answer. */
  sources: CitedSource[];
  mode: "routes" | "model" | "none";
};

/** Posts to /api/assistant and returns the JSON, or null when the call fails. */
export type Post = (body: unknown) => Promise<unknown | null>;

const sourceText = (entry: Entry) => {
  const lead = entry.label ? `${entry.label}: ` : "";
  return entry.detail && !entry.text.includes(entry.detail) ? `${lead}${entry.text} ${entry.detail}` : `${lead}${entry.text}`;
};

/**
 * Every route in assistant.ts answers first, so figures agree with the header and the risk block. A question no route answers goes to the model with
 * numbered sources from the record, the pack facts and the spoken lines. A model answer is shown only with sources that hold its figures.
 */
export async function askHistory(question: string, pack: CasePack, history: History, context: RiskContext, post: Post): Promise<HistoryReply> {
  const routed = routedAnswer(question, pack, context);
  // A named route answers first. The last-resort passage match gives way to the model when the model is there.
  if (routed.answer !== ROUTE_MISS && !routed.generic) return { text: routed.answer, citations: routed.citations, sources: [], mode: "routes" };
  const picked = retrieve(question, history.entries);
  if (!picked.length) return routed.generic ? { text: routed.answer, citations: routed.citations, sources: [], mode: "routes" } : { text: NOT_IN_RECORD, citations: [], sources: [], mode: "none" };
  const numbered: Numbered[] = picked.map((entry, index) => ({ n: index + 1, text: sourceText(entry) }));
  const reply = (await post({ kind: "history_answer", question, sources: numbered })) as { status?: string; answer?: string; sources?: number[] } | null;
  // The model failed or broke a rule: the routes' own words stand, as before.
  if (!reply || reply.status === "unavailable" || (reply.status !== "answer" && reply.status !== "none")) return { text: routed.answer, citations: routed.citations, sources: [], mode: "routes" };
  if (reply.status === "none") return { text: NOT_IN_RECORD, citations: [], sources: [], mode: "none" };
  // The page checks the answer again against the sources it sent.
  const verdict = validateAnswer({ answer: reply.answer, sources: reply.sources }, numbered);
  if (!verdict.ok) return { text: verdict.none ? NOT_IN_RECORD : routed.answer, citations: [], sources: [], mode: verdict.none ? "none" : "routes" };
  return { text: verdict.answer, citations: [], sources: verdict.cited.map((n) => ({ n, entry: picked[n - 1] })), mode: "model" };
}
