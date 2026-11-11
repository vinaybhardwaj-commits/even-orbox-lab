import { englishText, hasEnglish, speakerPrefix } from "./transcript";
import type { AssistantAnswer, CasePack, Citation, PackAnswer } from "./case-types";

/** Shown in the Night chat when a pack carries no quick_questions of its own. */
export const GENERIC_QUESTIONS = [
  "Was a Time Out done?",
  "Any alarms?",
  "What was said about blood loss?",
  "What was said about the drain?",
  "What antibiotics were mentioned?",
  "Any capture gaps?",
];

const notInRecord = /antibiotic.*ward|ward.*antibiotic|after (the )?handover|post[- ]?discharge|pathology|histology/i;
const blame = /who (screwed|messed) up|malpractice|negligence|who.*fault|rate (the )?(surgeon|team)|score (the )?(surgeon|team)/i;
const miss: Found = { answer: "Not in this record.", ids: [] };

const TIME_OUT = /\btime[- ]?out\b/i;
const ALARM = /\balarms?\b/i;
/** Drug-name stems that count as an antibiotic for the antibiotic question. */
const ANTIBIOTIC = /\b(cef\w*|\w*cillin|\w*mycin|\w*micin|\w*floxacin|\w*penem|vancomycin|metronidazole|gentamicin|amikacin|linezolid|doxycycline|cotrimoxazole)\b/i;

const cite = (pack: CasePack, id: string): Citation | null => {
  const item = [...pack.events, ...(pack.alarms ?? []), ...pack.clips, ...pack.timeline].find((entry) => entry.id === id);
  if (item) {
    return {
      t_start: item.t_start,
      t_end: item.t_end,
      artefact_id: item.id,
      label: "label" in item ? item.label : "title" in item ? item.title : item.text,
    };
  }
  const turn = pack.transcript?.find((entry) => entry.id === id);
  return turn ? {
    t_start: Math.max(0, turn.t_rel_ms - 5000),
    t_end: Math.min(pack.manifest.clock.duration_ms, turn.t_rel_ms + 10000),
    artefact_id: turn.id,
    label: `${speakerPrefix(turn.role)}${englishText(turn)}`,
  } : null;
};

/** The drain event is the one whose label is the recorded drain status. */
function drainEvent(pack: CasePack) {
  return pack.meta.drain && pack.meta.drain !== "Not in this pack"
    ? pack.events.find((item) => item.label === pack.meta.drain)
    : undefined;
}

type Found = { answer: string; ids: string[]; extra?: Citation[] };

const normalise = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

const knownId = (pack: CasePack, id: string) =>
  [...pack.events, ...(pack.alarms ?? []), ...pack.clips, ...pack.timeline].some((item) => item.id === id) || Boolean(pack.transcript?.some((line) => line.id === id));

/** A pack-authored answer entry as an answer. Null when it cites something the pack does not hold. */
function fromEntry(pack: CasePack, entry: PackAnswer | undefined): Found | null {
  const text = (entry?.text ?? entry?.answer ?? "").trim();
  if (!entry || !text) return null;
  const ids: string[] = [];
  const extra: Citation[] = [];
  for (const id of [entry.event_id, ...(entry.event_ids ?? [])]) if (id) ids.push(id);
  for (const item of entry.citations ?? []) {
    if (typeof item === "string") ids.push(item);
    else if (item && typeof item.artefact_id === "string") {
      if (knownId(pack, item.artefact_id)) ids.push(item.artefact_id);
      else if (Number.isFinite(item.t_start) && Number.isFinite(item.t_end)) extra.push(item);
    }
  }
  if (ids.some((id) => !knownId(pack, id))) return null;
  return { answer: text, ids: [...new Set(ids)], extra: extra.length ? extra : undefined };
}

/** Pack-authored answer for an assistant topic (derived/role.json "answers"). */
function packAnswer(pack: CasePack, key: string): Found | null {
  return fromEntry(pack, pack.role?.answers?.[key]);
}

/** Pack-authored answer whose key is this question. */
function questionAnswer(pack: CasePack, question: string): Found | null {
  const answers = pack.role?.answers;
  if (!answers) return null;
  const key = Object.keys(answers).find((item) => normalise(item) === normalise(question));
  return key ? fromEntry(pack, answers[key]) : null;
}

/** Topics a question can ask about, in the order they are answered. */
const TOPICS: [string, RegExp][] = [
  ["time_out", TIME_OUT],
  ["alarms", ALARM],
  ["capture_gaps", /capture gaps?|gaps? in (the )?(capture|record)/i],
  ["blood_loss", /blood.?loss|\bebl\b|how much blood/i],
  ["drain", /\bdrain\b/i],
  ["antibiotics", /antibiotic|antimicrobial|\bcef\w*/i],
];

/** Every topic the question names, answered from the pack; joined when there are several. A named topic the pack does not answer says so. */
function topicAnswers(pack: CasePack, question: string): Found | null {
  const named = TOPICS.filter(([, pattern]) => pattern.test(question)).map(([key]) => ({ key, found: packAnswer(pack, key) }));
  const found = named.map((item) => item.found).filter((item): item is Found => Boolean(item));
  if (!found.length) return null;
  if (named.length > found.length) {
    const missing = named.filter((item) => !item.found).map((item) => ({ name: item.key.replace(/_/g, " "), result: answerFor(item.key.replace(/_/g, " "), pack) }));
    const rest = missing.map((item) => item.result);
    const text = missing.map((item) => (item.result.answer === miss.answer ? `${item.name[0].toUpperCase()}${item.name.slice(1)}: ${miss.answer}` : item.result.answer));
    return {
      answer: [...found.map((item) => item.answer), ...text].join(" "),
      ids: [...new Set([...found, ...rest].flatMap((item) => item.ids))],
      extra: found.flatMap((item) => item.extra ?? []),
    };
  }
  const antibiotic = TOPICS[5][1].test(question) ? pack.role?.answers?.antibiotics?.derived_by : undefined;
  const answer = found.map((item) => item.answer).join(" ");
  return {
    answer: antibiotic ? `${answer} Based on ${antibiotic}.` : answer,
    ids: [...new Set(found.flatMap((item) => item.ids))],
    extra: found.flatMap((item) => item.extra ?? []),
  };
}

/** Events whose kind is in `kinds` (or any kind when empty) and whose label or note matches, plus matching transcript lines. */
function findRecord(pack: CasePack, pattern: RegExp, kinds: RegExp | null, limit = 3): Found | null {
  const events = pack.events.filter((item) => (!kinds || kinds.test(item.kind)) && pattern.test(`${item.label} ${item.note}`));
  const lines = (pack.transcript ?? []).filter((line) => pattern.test(`${hasEnglish(line) ? line.text_en : ""} ${line.text}`));
  const picked = [
    ...events.map((item) => ({ answer: item.note || item.label, id: item.id })),
    ...lines.map((line) => ({ answer: `${speakerPrefix(line.role)}${englishText(line)}`, id: line.id })),
  ].slice(0, limit);
  return picked.length ? { answer: picked.map((item) => item.answer).join(" "), ids: picked.map((item) => item.id) } : null;
}

function answerFor(question: string, pack: CasePack): Found {
  const q = question.toLowerCase().trim();
  if (blame.test(q)) {
    return { answer: "This record can describe documented events and responses, but it does not score people or determine fault.", ids: [] };
  }
  if (notInRecord.test(q)) return miss;
  const authored = questionAnswer(pack, question) ?? topicAnswers(pack, question);
  if (authored) return authored;
  if (/capture gaps?|gaps? in (the )?(capture|record)/.test(q)) {
    const gaps = pack.events.filter((item) => /gap/i.test(item.kind)).slice(0, 4);
    return gaps.length ? { answer: gaps.map((item) => item.note || item.label).join(" "), ids: gaps.map((item) => item.id) } : miss;
  }
  if (ALARM.test(q)) {
    const alarms = pack.alarms ?? [];
    if (alarms.length) {
      const shown = alarms.slice(0, 4);
      const more = alarms.length > shown.length ? ` and ${alarms.length - shown.length} more` : "";
      return { answer: `Monitor alarms: ${shown.map((item) => `${item.label} at ${clock(item.t_start)}${item.still_active ? ", still active at the end of the record" : ""}`).join("; ")}${more}.`, ids: shown.map((item) => item.id) };
    }
    return findRecord(pack, ALARM, /process|device|gap/i) ?? miss;
  }
  if (/blood.?loss|\bebl\b/.test(q)) {
    return findRecord(pack, /blood.?loss|\bebl\b/i, null) ?? miss;
  }
  if (/opioid|morphine|fentanyl|oxycodone|tramadol/.test(q)) {
    return miss;
  }
  if (/allerg|airway|comorbid/.test(q)) {
    const pac = pack.role?.pac;
    const held = pac && [pac.airway, pac.allergies, pac.comorbidities].every((value) => value && !/^(PAC · )?not in this (pack|record)/i.test(value));
    return held ? { answer: `Airway: ${pac.airway}. Allergies: ${pac.allergies}. Comorbidities: ${pac.comorbidities}.`, ids: [] } : miss;
  }
  if (/\bpac\b|pre.?anaesth|asa\b/.test(q)) {
    return pack.meta.asa === "Not in this pack"
      ? miss
      : { answer: `${pack.meta.asa} is recorded. Airway, allergies and comorbidities are not in this record.`, ids: [] };
  }
  if (/active orders?|orders? now|what.*orders?|post.?op.*(orders?|plan)|postoperative.*(orders?|plan)/.test(q)) {
    const orders = pack.role?.orders_now ?? [];
    return packAnswer(pack, "orders") ?? (orders.length ? { answer: `Orders now: ${orders.join("; ")}.`, ids: [] } : miss);
  }
  if (/\bdrain\b|leave in|left in|what did they leave|retained device/.test(q)) {
    const drain = drainEvent(pack);
    return drain ? { answer: `${drain.label}.`, ids: [drain.id] } : findRecord(pack, /\bdrain/i, null) ?? miss;
  }
  if (/antibiotic|antimicrobial|cefazolin|\bcef\w*/.test(q)) {
    // Only medications that are antibiotics, or spoken lines that name one; always say which.
    const medications = pack.meta.medications.filter((value) => ANTIBIOTIC.test(value));
    const spoken = findRecord({ ...pack, events: [] }, new RegExp(`antibiotic|antimicrobial|${ANTIBIOTIC.source}`, "i"), null);
    const parts: string[] = [];
    if (medications.length) {
      const dosed = medications.some((value) => /\d/.test(value));
      parts.push(`${medications.join(", ")} was given peri-operatively, from the case medication list.${dosed ? "" : " No dose is recorded in this case record."}`);
    }
    if (spoken) parts.push(`Named in spoken lines: ${spoken.answer}`);
    return parts.length ? { answer: parts.join(" "), ids: spoken?.ids ?? [] } : miss;
  }
  if (/when.*close|closure|did they close/.test(q) && /blood pressure|hypoten|\bbp\b|map\b|pressure drop/.test(q)) {
    const bp = pack.events.find((item) => item.kind === "physio");
    const close = pack.events.find((item) => item.kind === "phase" && /closure|close/i.test(item.label));
    if (bp && close) return { answer: `${bp.note} Closure began later, after the count was reconciled.`, ids: [bp.id, close.id] };
  }
  if (/when.*close|closure|did they close/.test(q)) {
    const close = pack.events.find((item) => item.kind === "phase" && /closure|close/i.test(item.label));
    return close ? { answer: close.note, ids: [close.id] } : miss;
  }
  if (/blood pressure|hypoten|\bbp\b|\bmap\b|pressure drop|low pressure/.test(q)) {
    const event = pack.events.find((item) => item.kind === "physio");
    return event
      ? { answer: event.note, ids: [event.id] }
      : miss;
  }
  if (TIME_OUT.test(q)) {
    const items = pack.events.filter((item) => TIME_OUT.test(item.label));
    return items.length
      ? { answer: items.map((item) => item.note).join(" "), ids: items.map((item) => item.id) }
      : findRecord(pack, TIME_OUT, /process|device|gap/i) ?? miss;
  }
  if (/stump|sutur|clipp/.test(q)) {
    return packAnswer(pack, "stump") ?? miss;
  }
  if (/field|gallbladder off|liver bed|adhesion/.test(q)) {
    const drain = drainEvent(pack);
    const items = pack.events.filter((item) => item.kind === "field" || item.id === drain?.id);
    return items.length
      ? { answer: items.map((item) => item.note).join(" "), ids: items.map((item) => item.id) }
      : miss;
  }
  if (/traffic|door|people|occupancy|position swap|swapped/.test(q)) {
    const items = pack.events.filter((item) => ["door", "swap"].includes(item.kind));
    const trafficClip = pack.clips.find((item) => item.id.includes("traffic"));
    return items.length && trafficClip
      ? { answer: trafficClip.note, ids: [trafficClip.id] }
      : miss;
  }
  if (/critical view|cvs|cystic duct|cystic artery|calot|common bile|cbd|structure/.test(q)) {
    return packAnswer(pack, "cvs") ?? miss;
  }
  if (/pacu|watch|handoff/.test(q)) {
    if (!pack.watchlist.length) return miss;
    return {
      answer: pack.watchlist.map((item) => `${item.title}: ${item.detail}`).join(" "),
      ids: pack.watchlist.map((item) => item.source),
    };
  }
  if (/bleed|bleeding|loss of view|lost.*view/.test(q)) {
    const item = pack.events.find((event) => /bleed|loss of view/i.test(`${event.label} ${event.note}`));
    return item ? { answer: item.note, ids: [item.id] } : miss;
  }
  if (/family|plain language/.test(q)) {
    const items = pack.events.filter((item) => ["physio", "structure", "cvs"].includes(item.kind));
    return { answer: pack.familySummary, ids: items.slice(0, 3).map((item) => item.id) };
  }
  if (/an(a)?esthesia.*tell|surgery.*respond|acknowledge/.test(q)) {
    const item = pack.events.find((event) => event.id.includes("hypotension"));
    return item
      ? { answer: item.note, ids: [item.id] }
      : miss;
  }
  const stopwords = new Set(["about", "after", "before", "could", "does", "from", "have", "there", "these", "this", "what", "when", "where", "which", "with", "were"]);
  const terms = q.split(/\W+/).filter((term) => term.length > 2 && !stopwords.has(term));
  const passages = [
    ...pack.events.map((item) => ({ answer: item.note, id: item.id, text: `${item.label} ${item.note}` })),
    ...pack.clips.map((item) => ({ answer: item.note, id: item.id, text: `${item.title} ${item.note}` })),
    ...pack.timeline.map((item) => ({ answer: item.text, id: item.id, text: item.text })),
    ...(pack.transcript ?? []).map((item) => ({ answer: `${speakerPrefix(item.role)}${englishText(item)}`, id: item.id, text: `${hasEnglish(item) ? item.text_en : ""} ${item.text}` })),
    ...pack.watchlist.map((item) => ({ answer: item.detail, id: item.source, text: `${item.title} ${item.detail}` })),
    ...pack.handoff.actions.map((answer) => ({ answer, id: "", text: answer })),
    ...pack.meta.medications.map((medication) => ({ answer: `${medication} was given.`, id: "", text: medication })),
  ];
  const candidates = passages
    .map((passage) => ({ passage, score: terms.filter((term) => passage.text.toLowerCase().includes(term)).length }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);
  return candidates.length
    ? {
        answer: candidates.map(({ passage }) => passage.answer).join(" "),
        ids: candidates.map(({ passage }) => passage.id).filter(Boolean),
      }
    : miss;
}

/** T+h:mm:ss on the case clock. */
function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `T+${Math.floor(seconds / 3600)}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
}

export function extractiveAnswer(question: string, pack: CasePack): AssistantAnswer {
  const result = answerFor(question, pack);
  return {
    answer: result.answer,
    citations: [...result.ids.map((id) => cite(pack, id)).filter((item): item is Citation => Boolean(item)), ...(result.extra ?? [])],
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
  return {
    fallback,
    context: {
      events,
      transcript_windows: windows ?? [],
      phases: pack.phases,
      timeline: pack.timeline,
      handoff: pack.handoff,
      case_meta: {
        asa: pack.meta.asa,
        drain: pack.meta.drain,
        medications: pack.meta.medications,
      },
    },
  };
}
