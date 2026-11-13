import { routedAnswer } from "../assistant";
import type { CasePack, Citation } from "../case-types";
import type { RiskContext } from "../risk";
import type { Entry, History } from "./facts";
import { NOT_IN_RECORD, validateAnswer, type Numbered } from "./grounding";
import { intentOf, namesMap, namesRate, retrieve } from "./retrieve";

export type CitedSource = { n: number; entry: Entry };
export type HistoryReply = {
  text: string;
  /** Theatre moments from the routes, clickable as before. */
  citations: Citation[];
  /** Numbered sources of the answer: the record entry or the theatre moment it comes from. */
  sources: CitedSource[];
  mode: "routes" | "model" | "record" | "none";
};

/** Posts to /api/assistant and returns the JSON, or null when the call fails. */
export type Post = (body: unknown) => Promise<unknown | null>;

const sourceText = (entry: Entry) => {
  const lead = entry.label ? `${entry.label}: ` : "";
  return entry.detail && !entry.text.includes(entry.detail) ? `${lead}${entry.text} ${entry.detail}` : `${lead}${entry.text}`;
};
const shortText = (entry: Entry) => `${entry.label ? `${entry.label}: ` : ""}${entry.text}`;

/** Questions the theatre record answers (monitor, ventilator, alarms, room events): the routes of assistant.ts, which read the pack's OR Box data. */
const THEATRE_Q = /\balarms?\b|ventilat|respirat|\bpeep\b|\betco2\b|\bpplat\b|\bppeak\b|time[- ]?out|temperature|\bgap/i;

type ModelReply = { status?: string; answer?: string; sources?: number[] } | null;

/** The pack without the old derived role file: the chat reads record v2, the pack's own data and the room, nothing else. */
const withoutRole = (pack: CasePack): CasePack => ({ ...pack, role: null, watchlist: [], handoff: { ...pack.handoff, actions: [] } }) as CasePack;

/**
 * Where an answer comes from, in this order: the sources that belong to the questions a covering doctor asks; the theatre routes for monitor and ventilator
 * questions; a word match over every entry of the record. The model reads the numbered sources and answers from them; with no model, or when its text breaks a
 * rule, the first sources are shown word for word. Every answer carries its numbered sources.
 */
export async function askHistory(question: string, pack: CasePack, history: History, context: RiskContext, post: Post): Promise<HistoryReply> {
  const fromSources = async (chosen: Entry[], noneMeansNone: boolean, held: Entry[] = []): Promise<HistoryReply> => {
    const given: Numbered[] = chosen.map((entry, index) => ({ n: index + 1, text: sourceText(entry) }));
    const modelReply = (await post({ kind: "history_answer", question, sources: given })) as ModelReply;
    if (modelReply?.status === "answer") {
      const verdict = validateAnswer({ answer: modelReply.answer, sources: modelReply.sources }, given);
      if (verdict.ok) return { text: verdict.answer, citations: [], sources: verdict.cited.map((n) => ({ n, entry: chosen[n - 1] })), mode: "model" };
    }
    if (modelReply?.status === "none" && noneMeansNone && !held.length) return { text: NOT_IN_RECORD, citations: [], sources: [], mode: "none" };
    // No model, or its text broke a rule, or the record holds every word asked: the first sources, word for word.
    const shown = (modelReply?.status === "none" && held.length ? held : chosen).slice(0, 3);
    return { text: shown.map((entry, index) => `${shortText(entry)} [${index + 1}]`).join(" "), citations: [], sources: shown.map((entry, index) => ({ n: index + 1, entry })), mode: "record" };
  };

  const intent = intentOf(question);
  if (intent) {
    let chosen = intent.pick(history.entries);
    if (intent.id === "single") chosen = chosen.filter((entry) => (entry.id === "single-map" ? namesMap(question) || !namesRate(question) : namesRate(question) || !namesMap(question)));
    if (chosen.length) return fromSources(chosen, false);
  }
  if (THEATRE_Q.test(question)) {
    const routed = routedAnswer(question, withoutRole(pack), context);
    if (routed.answer !== NOT_IN_RECORD && !routed.generic) {
      const first = routed.citations[0];
      const entry: Entry = { id: "route", kind: "theatre", group: "fields", label: "Theatre record", text: routed.answer, sort: 0, at: null, ...(first ? { cite: first } : {}) };
      return { text: routed.answer, citations: routed.citations, sources: [{ n: 1, entry }], mode: "routes" };
    }
  }
  const picked = retrieve(question, history.entries);
  if (picked.length) return fromSources(picked, true, picked.full);
  return { text: NOT_IN_RECORD, citations: [], sources: [], mode: "none" };
}
