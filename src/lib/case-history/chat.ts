import { routedAnswer } from "../assistant";
import type { CasePack, Citation } from "../case-types";
import type { RiskContext } from "../risk";
import { ISO_STAMP, stampOf, type Entry, type History } from "./facts";
import { NOT_IN_RECORD, validateAnswer, type Numbered } from "./grounding";
import { contentHits, holdsOrders, intentOf, kindEntries, namesField, namesMap, namesRate, namesUnheldThing, pickFor, retrieve } from "./retrieve";

export type CitedSource = { n: number; entry: Entry };
export type HistoryReply = {
  text: string;
  /** Theatre moments from the routes, clickable as before. */
  citations: Citation[];
  /** Numbered sources of the answer: the record entry or the theatre moment it comes from. */
  sources: CitedSource[];
  mode: "routes" | "model" | "record" | "none" | "nomodel";
};

/** Posts to /api/assistant and returns the JSON, or null when the call fails. */
export type Post = (body: unknown) => Promise<unknown | null>;

const sourceText = (entry: Entry) => {
  const lead = entry.label ? `${entry.label}: ` : "";
  return entry.detail && !entry.text.includes(entry.detail) ? `${lead}${entry.text} ${entry.detail}` : `${lead}${entry.text}`;
};
/** With no model and no field that matches, this is the whole reply: it never says the record lacks the fact. */
export const NO_MODEL_REPLY = "No answer without the model. See the time line and the check-in list.";
export const MENTION_LABEL = "Record rows that mention this";

const shortText = (entry: Entry) => `${entry.label ? `${entry.label}: ` : ""}${entry.text}`;

/** A question about the time after surgery: the record's values from before surgery never answer it. */
const AFTER_SURGERY = /\b(?:after|post|following|since)[- ]?(?:the )?(?:surgery|operation|op|theatre)\b|post-?op\w*|postoperative/i;
/** What stays for such a question whatever its time: the orders, where the patient is, the to-do lines. */
const TIMELESS = /^(?:orders|ot-orders|now-|todo-)/;

/** Every time on screen reads "11 Nov 12:08", or "12:08" inside one day: no seconds, no ISO stamp, also in chat answers. */
const tidyTimes = (pack: CasePack, history: History) => (text: string) =>
  text.replace(ISO_STAMP, (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? stampOf(pack, ms, false, history.multiDay) : iso; }).replace(/\b(\d{1,2}:\d{2}):\d{2}\b(?!:)/g, "$1");

/** The whole record, grouped and labelled, as the sources of every question: PAC, Hospital OT note, orders, course and transfers, then our own figures. */
function recordSources(history: History): Entry[] {
  const rank = (entry: Entry) => (entry.id.startsWith("f-pac-") || entry.id.startsWith("pac-") ? 0 : entry.id.startsWith("f-ot-") || entry.id === "ot-note" || entry.id === "operation" ? 1 : entry.id.startsWith("orders") || entry.id === "ot-orders" ? 2 : entry.id.startsWith("course-") ? 3 : 4);
  return history.entries.filter((entry) => entry.kind === "record" && entry.group !== "speech").map((entry, index) => ({ entry, index })).sort((a, b) => rank(a.entry) - rank(b.entry) || a.index - b.index).map(({ entry }) => entry);
}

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
  const tidy = tidyTimes(pack, history);
  const after = AFTER_SURGERY.test(question);
  const timely = (entry: Entry) => !after || TIMELESS.test(entry.id) || entry.at === null || entry.at >= history.end;
  const clean = (entry: Entry): Entry => ({ ...entry, text: tidy(entry.text), ...(entry.detail ? { detail: tidy(entry.detail) } : {}) });
  /** No model and no field that matches: up to three rows of the record (PAC, Hospital OT note, orders, course notes) that hold two or more words of the question. Room speech never. */
  const mentions = (): HistoryReply => {
    const rows = recordSources(history).filter((entry) => entry.kind === "record" && (entry.id.startsWith("pac") || entry.id.startsWith("f-pac-") || entry.id === "ot-note" || entry.id === "ot-orders" || entry.id.startsWith("orders") || entry.id.startsWith("f-ot-") || entry.label === "Progress note" || entry.label === "Order"))
      .map((entry) => ({ entry, hits: contentHits(question, entry) })).filter((item) => item.hits >= 2).sort((a, b) => b.hits - a.hits).slice(0, 3);
    const shown = rows.map(({ entry }) => clean({ ...entry, label: `${entry.label}${entry.at !== null ? `, ${stampOf(pack, entry.at, false, history.multiDay)}` : ""}` }));
    return { text: NO_MODEL_REPLY, citations: [], sources: shown.map((entry, index) => ({ n: index + 1, entry })), mode: "nomodel" };
  };
  const fromSources = async (chosenAll: Entry[], noneMeansNone: boolean, held: Entry[] = [], fieldEmpty = false): Promise<HistoryReply> => {
    const chosen = chosenAll.filter(timely).map(clean);
    // The model reads the whole record on every question: the chosen sources first, then every field of the record, grouped and labelled.
    const rest = recordSources(history).filter(timely).map(clean).filter((entry) => !chosen.some((item) => item.id === entry.id));
    const all = [...chosen, ...rest];
    const given: Numbered[] = all.map((entry, index) => ({ n: index + 1, text: sourceText(entry) }));
    const modelReply = (await post({ kind: "history_answer", question, sources: given })) as ModelReply;
    if (modelReply?.status === "answer") {
      const verdict = validateAnswer({ answer: modelReply.answer, sources: modelReply.sources }, given);
      if (verdict.ok) return { text: tidy(verdict.answer), citations: [], sources: verdict.cited.map((n) => ({ n, entry: all[n - 1] })), mode: "model" };
    }
    const heldNow = held.filter(timely).map(clean);
    // "Not in the record." is a fact: the model read the whole record and found nothing, or the question names a field of the record and that field is empty.
    const none: HistoryReply = { text: NOT_IN_RECORD, citations: [], sources: [], mode: "none" };
    if (!chosen.length) return modelReply?.status === "none" || fieldEmpty ? none : mentions();
    if (modelReply?.status === "none" && noneMeansNone && !heldNow.length) return none;
    // No model, or its text broke a rule, or the record holds every word asked: the first sources, word for word.
    const shown = (modelReply?.status === "none" && heldNow.length ? heldNow : chosen).slice(0, 3);
    return { text: shown.map((entry, index) => `${shortText(entry)} [${index + 1}]`).join(" "), citations: [], sources: shown.map((entry, index) => ({ n: index + 1, entry })), mode: "record" };
  };

  // Orders by kind (antibiotic, pain medicine, blood thinner, ...): the order lines of that kind from every order set, word for word.
  // A thing the record does not hold (day-one pressure, drain output, the antibiotic before surgery): no nearby field stands in for it.
  if (namesUnheldThing(question, intentOf(question))) return fromSources([], true, [], false);
  const byKind = kindEntries(question, history.entries);
  if (byKind?.length) return fromSources(byKind, false);
  const intent = intentOf(question);
  const fieldEmpty = namesField(intent) || (byKind !== null && !holdsOrders(history.entries));
  if (intent) {
    let chosen = pickFor(intent, history.entries);
    if (intent.id === "single") chosen = chosen.filter((entry) => (entry.id === "single-map" ? namesMap(question) || !namesRate(question) : namesRate(question) || !namesMap(question)));
    if (chosen.length) return fromSources(chosen, false);
  }
  if (THEATRE_Q.test(question)) {
    const routed = routedAnswer(question, withoutRole(pack), context);
    if (routed.answer !== NOT_IN_RECORD && !routed.generic) {
      const first = routed.citations[0];
      const entry: Entry = { id: "route", kind: "theatre", group: "fields", label: "Theatre record", text: routed.answer, sort: 0, at: null, ...(first ? { cite: first } : {}) };
      return { text: tidy(routed.answer), citations: routed.citations, sources: [{ n: 1, entry: clean(entry) }], mode: "routes" };
    }
  }
  const picked = retrieve(question, history.entries);
  // No source of its own: the model still reads the whole record. With no model: "Not in the record." only when a field asked for is empty, else the reply that names no answer.
  return fromSources(picked, true, picked.full, fieldEmpty);
}
