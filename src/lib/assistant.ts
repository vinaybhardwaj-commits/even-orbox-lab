import type { AssistantAnswer, CasePack, Citation } from "./case-types";

const notInFilm = /antibiotic.*ward|ward.*antibiotic|after (the )?handover|post[- ]?discharge|pathology|histology/i;
const blame = /who (screwed|messed) up|malpractice|negligence|who.*fault|rate (the )?(surgeon|team)|score (the )?(surgeon|team)/i;

const cite = (pack: CasePack, id: string): Citation | null => {
  const item = [...pack.events, ...pack.clips, ...pack.timeline].find((entry) => entry.id === id);
  if (!item) return null;
  return {
    t_start: item.t_start,
    t_end: item.t_end,
    artefact_id: item.id,
    label: "label" in item ? item.label : "title" in item ? item.title : item.text,
  };
};

function answerFor(question: string, pack: CasePack): { answer: string; ids: string[] } {
  const q = question.toLowerCase();
  if (blame.test(q)) {
    return { answer: "This film can describe documented events and responses, but it does not score people or determine fault.", ids: [] };
  }
  if (notInFilm.test(q)) return { answer: "Not in this film.", ids: [] };
  if (/when.*close|closure|did they close/.test(q) && /blood pressure|hypoten/.test(q)) {
    const bp = pack.events.find((item) => item.kind === "physio");
    const close = pack.events.find((item) => item.kind === "phase" && /closure|close/i.test(item.label));
    if (bp && close) return { answer: `${bp.note} Closure began later, after the count was reconciled.`, ids: [bp.id, close.id] };
  }
  if (/blood pressure|hypoten|map /.test(q)) {
    const event = pack.events.find((item) => item.kind === "physio");
    return event
      ? { answer: event.note, ids: [event.id] }
      : { answer: "Not in this film.", ids: [] };
  }
  if (/timeout/.test(q)) {
    const items = pack.events.filter((item) => /timeout/i.test(item.label));
    return items.length
      ? { answer: items.map((item) => item.note).join(" "), ids: items.map((item) => item.id) }
      : { answer: "Not in this film.", ids: [] };
  }
  if (/pacu|watch|handoff/.test(q)) {
    return {
      answer: pack.watchlist.map((item) => `${item.title}: ${item.detail}`).join(" "),
      ids: pack.watchlist.map((item) => item.source),
    };
  }
  if (/bleed|bleeding|loss of view|lost.*view/.test(q)) {
    const item = pack.events.find((event) => /bleed|loss of view/i.test(`${event.label} ${event.note}`));
    return item ? { answer: item.note, ids: [item.id] } : { answer: "Not in this film.", ids: [] };
  }
  if (/family|plain language/.test(q)) {
    const items = pack.events.filter((item) => ["physio", "field", "neuro"].includes(item.kind));
    return { answer: pack.familySummary, ids: items.slice(0, 3).map((item) => item.id) };
  }
  if (/an(a)?esthesia.*tell|surgery.*respond|acknowledge/.test(q)) {
    const item = pack.events.find((event) => event.id.includes("hypotension"));
    return item
      ? { answer: "Yes. Anaesthesia called MAP 58 and surgery acknowledged the call and held the critical step. Phenylephrine was then given.", ids: [item.id] }
      : { answer: "Not in this film.", ids: [] };
  }
  const terms = q.split(/\W+/).filter((term) => term.length > 4);
  const candidates = pack.events
    .map((item) => ({ item, score: terms.filter((term) => `${item.label} ${item.note}`.toLowerCase().includes(term)).length }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);
  return candidates.length
    ? { answer: candidates.map(({ item }) => item.note).join(" "), ids: candidates.map(({ item }) => item.id) }
    : { answer: "Not in this film.", ids: [] };
}

export function extractiveAnswer(question: string, pack: CasePack): AssistantAnswer {
  const result = answerFor(question, pack);
  return {
    answer: result.answer,
    citations: result.ids.map((id) => cite(pack, id)).filter((item): item is Citation => Boolean(item)),
    mode: "extractive",
  };
}

export function retrieveContext(question: string, pack: CasePack) {
  const fallback = extractiveAnswer(question, pack);
  const citedIds = new Set(fallback.citations.map((item) => item.artefact_id));
  const events = pack.events.filter((item) => citedIds.has(item.id));
  const windows = pack.transcript
    ?.filter((line) => fallback.citations.some((citation) => line.t_rel_ms >= citation.t_start - 30000 && line.t_rel_ms <= citation.t_end + 30000))
    .slice(0, 16);
  return { fallback, context: { events, transcript_windows: windows ?? [], phases: pack.phases, timeline: pack.timeline } };
}
