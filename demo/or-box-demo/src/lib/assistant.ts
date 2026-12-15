import { englishText, hasEnglish, speakerPrefix } from "./transcript";
import { processKind, MILESTONE_WINDOW_MS, roomClock } from "./milestones";
import { sentenceLabel } from "./label";
import type { AssistantAnswer, CasePack, Citation, PackAnswer } from "./case-types";
import { recordOfMeta } from "./record-v2";
import { pacOf } from "./pac";
import { cleanRows } from "./vitals";
import { alarmCounts, hasVentilator, maxOf, minOf, modeRuns } from "./vent";
import { afterLine, eblRangeStatement, eblRangeWords, eblWords, headerAsa, medianWords, recordDrain, recordEbl, riskAnswer, riskFor, SOURCE_NAME, type RiskContext } from "./risk";
import { wandererFor } from "./wanderer";

/** Shown in the Case history chat when a pack carries no quick_questions of its own. */
export const GENERIC_QUESTIONS = [
  "Was a Time Out done?",
  "Any alarms?",
  "What was said about blood loss?",
  "What was said about the drain?",
  "What antibiotics were mentioned?",
];

/** Topics this record never holds. */
const NOT_HELD = /after (the )?handover|post[- ]?discharge|pathology|histology/i;
/** A question about the time after the operation. The intra-op dose never answers it; orders_now may. */
const AFTER_OP = /post[- ]?op(erative)?\b|still on|\bward\b|after (the )?(operation|surgery|handover)|\btonight\b|overnight|continue[sd]?\b/i;
const ANTIBIOTIC_Q = /antibiotic|antimicrobial|\bcef\w*/i;
const blame = /\bblame|who (screwed|messed) up|malpractice|negligen|\bfault\b|responsible for|rate (the )?(surgeon|team|anaesthetist|nurse)|score (the )?(surgeon|team)/i;
const miss: Found = { answer: "Not in the record.", ids: [] };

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
  const drain = pack.meta.drain?.trim();
  return drain && drain !== "Not in this pack"
    ? pack.events.find((item) => item.label === drain || item.label === sentenceLabel(drain))
    : undefined;
}

type Found = { answer: string; ids: string[]; extra?: Citation[]; /** From the last-resort passage match, not from a named route. */ generic?: boolean };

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
  const plain = (value: string) => normalise(value).replace(/[?!.\s]+$/, "");
  const key = Object.keys(answers).find((item) => plain(item) === plain(question));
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

/** Antibiotic orders that are in force now (derived/role.json orders_now); the intra-op dose is never used. */
function afterOpAntibiotic(pack: CasePack): Found {
  const orders = (pack.role?.orders_now ?? []).filter((order) => ANTIBIOTIC.test(order) || /antibiotic/i.test(order));
  return orders.length ? { answer: `Orders now: ${orders.join("; ")}.`, ids: [] } : miss;
}

/** Every topic the question names, answered from the pack; joined when there are several. A named topic the pack does not answer says so. */
function topicAnswers(pack: CasePack, question: string): Found | null {
  const afterOp = AFTER_OP.test(question) && ANTIBIOTIC_Q.test(question);
  const named = TOPICS.filter(([key, pattern]) => pattern.test(question) && !(afterOp && key === "antibiotics")).map(([key]) => ({ key, found: packAnswer(pack, key) }));
  if (afterOp) {
    const orders = afterOpAntibiotic(pack);
    const others = named.length ? topicAnswers(pack, question.replace(ANTIBIOTIC_Q, " ")) : null;
    if (!others) return orders;
    return { answer: `${others.answer} ${orders.answer === miss.answer ? `Antibiotics: ${miss.answer}` : orders.answer}`, ids: others.ids, extra: others.extra };
  }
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
  const answer = found.map((item) => item.answer).join(" ");
  return {
    answer,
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

/** A question about respiratory rate or ventilation changes. */
const RESP_Q = /respiratory rate|resp(iration)? rate|breathing rate|\brr\b|ventilat\w*/i;

/** A respiratory-rate change counts when the new level is more than this far from the old one... */
const RR_STEP = 2;
/** ...and holds (stays within RR_STEP of itself) for at least this long. */
const RR_HOLD_MS = 3 * 60000;
const RR_MAX_LISTED = 5;

/**
 * Respiratory rate from the physio rows: its range, and where it moved by more than 2 and held for 3 minutes or more.
 * Flips between adjacent values are not changes. Times are on the room clock.
 */
function respiratoryAnswer(pack: CasePack): Found {
  // Rows inside the plausibility bounds only (4 to 60 per minute).
  const rows = cleanRows(pack.physio).filter((sample) => sample.rr != null) as { t: number; rr: number }[];
  if (!rows.length) return miss;
  const values = rows.map((row) => row.rr);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const lastT = rows[rows.length - 1].t;
  const changes: string[] = [];
  let base = rows[0].rr;
  rows.forEach((row) => {
    if (Math.abs(row.rr - base) <= RR_STEP) return;
    // The new level must be followed for RR_HOLD_MS by rows that stay near it, and the record must reach that far.
    const held = row.t + RR_HOLD_MS <= lastT && rows.filter((other) => other.t >= row.t && other.t <= row.t + RR_HOLD_MS).every((other) => Math.abs(other.rr - row.rr) <= RR_STEP);
    if (!held) return;
    changes.push(`${base} to ${row.rr} at ${at(pack, row.t)}`);
    base = row.rr;
  });
  const range = lo === hi ? `Respiratory rate ${lo} per minute throughout.` : `Respiratory rate ranged ${lo} to ${hi} per minute.`;
  const shown = changes.slice(0, RR_MAX_LISTED);
  const more = changes.length > shown.length ? ` and ${changes.length - shown.length} more` : "";
  const lowest = rows.reduce((best, row) => (row.rr < best.rr ? row : best));
  const highest = rows.reduce((best, row) => (row.rr > best.rr ? row : best));
  const ends = ` Lowest ${lowest.rr} at ${atSec(pack, lowest.t)}, highest ${highest.rr} at ${atSec(pack, highest.t)}, last ${rows[rows.length - 1].rr} at ${atSec(pack, rows[rows.length - 1].t)}.`;
  return { answer: `${shown.length ? `${range} Changed by more than 2 and held for 3 minutes or more: ${shown.join("; ")}${more}.` : `${range} No change of more than 2 that held for 3 minutes.`}${ends}`, ids: [] };
}

/** Blood loss (and the drain, when asked): the recorded value first, then what was said beforehand. */
const BLOOD_Q = /blood.?loss|\bebl\b|how much blood/;
const SAID_Q = /\b(said|say|mention\w*|stated|told|heard|expect\w*)\b/;

function bloodDrainAnswer(pack: CasePack, q: string): Found | null {
  if (!BLOOD_Q.test(q) || SAID_Q.test(q)) return null;
  const fromRecord = recordEbl(pack);
  const ebl = fromRecord ? `${fromRecord.ml} mL` : pack.meta.ebl?.trim();
  if (!ebl || /^not in this (pack|record)/i.test(ebl)) return null;
  const parts = [`${ebl.replace(/\.$/, "")} recorded.`];
  const drain = recordDrain(pack) ?? pack.meta.drain?.trim();
  if (/\bdrain\b/.test(q) && drain && !/^not in this (pack|record)/i.test(drain)) parts.push(`${drain.replace(/\.$/, "")}.`);
  const authored = fromEntry(pack, pack.role?.answers?.blood_loss);
  let ids: string[] = [];
  if (authored) {
    // Keep the sentence about what was expected; the recorded total is already first. "about" stays only if a cited line says it.
    const cited = authored.ids.map((id) => pack.transcript?.find((line) => line.id === id)?.text ?? "").join(" ");
    const kept = authored.answer.split(/(?<=\.)\s+/).filter((sentence) => !/\b(in all|was recorded|were recorded)\b/i.test(sentence)).map((sentence) => (/\babout\b/i.test(cited) ? sentence : sentence.replace(/\babout\s+/gi, "")));
    parts.push(...kept);
    ids = authored.ids;
  }
  return { answer: parts.join(" "), ids };
}

/** A time on the room clock, or the case clock when the pack has no room clock. */
const at = (pack: CasePack, ms: number) => roomClock(pack, ms) ?? clock(ms);

const BP_Q = /blood pressure|hypoten|\bbp\b|\bmap\b|pressure drop|low pressure/;
const PRESSURE_ROW = /pressure|hypotens|nibp|\bbp\b|\bmap\b/i;

/** Blood pressure after the block: the pack's own what_changed row (times, treatment), not the alarm event note. */
function pressureAfterBlock(pack: CasePack, q: string): Found | null {
  if (!BP_Q.test(q) || !/spinal|epidural|block|\bcse\b|anaesthe/.test(q)) return null;
  const row = (pack.role?.what_changed ?? []).find((item) => PRESSURE_ROW.test(item.text) && pack.events.some((event) => event.id === item.event_id && event.kind === "physio"));
  return row ? { answer: row.text, ids: [row.event_id] } : null;
}

/** When the spinal (or block) was given: the block event and its time span, never a later report line. */
function blockTime(pack: CasePack, q: string): Found | null {
  const asked = /\bwhen\b|what time|\btime\b/.test(q) && /spinal|epidural|\bblock\b|\bcse\b/.test(q) && /given|done|performed|placed|put|administered|inserted|started|\bwas\b/.test(q);
  if (!asked) return null;
  const events = pack.events.filter((item) => !/^sv-/.test(item.id) && !/physio|device|gap/i.test(item.kind) && /spinal|epidural|\bblock\b|\bcse\b/i.test(item.label));
  const event = events.find((item) => item.t_end > item.t_start) ?? events[0];
  if (!event) return null;
  const label = event.label.replace(/\.$/, "");
  return { answer: event.t_end > event.t_start ? `${label}, from ${at(pack, event.t_start)} to ${at(pack, event.t_end)}.` : `${label} at ${at(pack, event.t_start)}.`, ids: [event.id] };
}

/** Operation start and end: the milestones (patient on table, table empty), said as what they are. */
function operationTimes(pack: CasePack, q: string): Found | null {
  if (!/\b(operation|surgery|procedure|case)\b/.test(q) || /tourniquet|anaesth|spinal|block|antibiotic|incision|drain|alarm/.test(q)) return null;
  const wantStart = /\b(start|started|begin|began|commence\w*)\b/.test(q);
  const wantEnd = /\b(end|ended|finish\w*|over|complete[d]?)\b/.test(q);
  if (!wantStart && !wantEnd) return null;
  const mark = (kind: string) => pack.milestones.find((item) => item.kind === kind);
  const echo = (kind: string, ms: number) => pack.events.find((event) => processKind(event) === kind && Math.abs(event.t_start - ms) <= MILESTONE_WINDOW_MS)?.id;
  const parts: string[] = [];
  const ids: string[] = [];
  if (wantStart) {
    const on = mark("patient_on_table");
    const draped = mark("draped");
    if (on) {
      parts.push(`The record marks patient on the table at ${at(pack, on.t_rel_ms)}${draped ? ` and draped at ${at(pack, draped.t_rel_ms)}` : ""}, not the first incision.`);
      ids.push(...[echo("patient_on_table", on.t_rel_ms)].filter((id): id is string => Boolean(id)));
    } else if (pack.meta.start && pack.meta.start !== "Not in this pack") parts.push(`The case record gives a start of ${pack.meta.start}.`);
  }
  if (wantEnd) {
    const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
    if (off) {
      parts.push(`The record marks table empty at ${at(pack, off.t_rel_ms)}, not the end of closure.`);
      ids.push(...[echo("table_empty", off.t_rel_ms)].filter((id): id is string => Boolean(id)));
    } else if (pack.meta.end && pack.meta.end !== "Not in this pack") parts.push(`The case record gives an end of ${pack.meta.end}.`);
  }
  return parts.length ? { answer: parts.join(" "), ids } : null;
}

/** Questions the physio and device rows answer. */
const VENT_Q = /ventilat|\bvent\b|\bmodes?\b|\bvcv\b|\bsimv\b|mechanical/;
const PEAK_Q = /(\b(peak|max(imum)?|highest)\b[^?]*\bpressure)|\bppeak\b|peak airway|airway pressure/;
const LOW_SPO2_Q = /\b(lowest|minimum|min|nadir|worst)\b[^?]*(spo2|sp02|saturation|\bsats?\b)|(spo2|saturation|\bsats?\b)[^?]*\b(lowest|minimum|nadir)\b/;
const TABLE_Q = /\btable\b/;

const rowCite = (artefact_id: string, t: number, label: string, pack: CasePack, after = 10000): Citation => ({
  t_start: Math.max(0, t - 5000),
  t_end: Math.min(pack.manifest.clock.duration_ms, t + after),
  artefact_id,
  label,
});

/** A time on the room clock with seconds, or the case clock. */
const atSec = (pack: CasePack, ms: number) => roomClock(pack, ms, true) ?? clock(ms);

function ventilationAnswer(pack: CasePack): Found {
  const runs = modeRuns(pack.physio);
  const running = runs.filter((run) => run.mode !== "Standby");
  if (!running.length) return miss;
  const changes = running.filter((run, i) => i > 0 && run.mode !== running[i - 1].mode).length;
  const parts = running.map((run, i) => `${run.mode} from ${atSec(pack, run.t_start)}${i === 0 ? "" : ` (changed from ${running[i - 1].mode})`}`);
  const standby = runs.filter((run) => run.mode === "Standby" && run.t_start > running[0].t_start);
  const tail = standby.length ? ` Standby from ${atSec(pack, standby[standby.length - 1].t_start)}.` : "";
  const lead = changes === 0 ? "The ventilator stayed in one mode, no change." : `The ventilator mode changed ${changes} ${changes === 1 ? "time" : "times"}.`;
  const ids: string[] = [];
  const extra: Citation[] = [];
  running.slice(0, 8).forEach((run, i) => {
    const event = pack.events.find((item) => /ventilator mode/i.test(item.label) && Math.abs(item.t_start - run.t_start) <= 30000);
    if (event) ids.push(event.id);
    else extra.push(rowCite(`vent-${i + 1}`, run.t_start, `Ventilator ${run.mode}`, pack, Math.max(10000, run.t_end - run.t_start)));
  });
  return { answer: `${lead} ${parts.join("; ")}.${tail}`, ids, extra };
}

function peakPressureAnswer(pack: CasePack): Found {
  const best = maxOf(pack.physio, "ppeak");
  if (!best) return miss;
  return { answer: `Peak airway pressure reached a maximum of ${best.value} cmH2O at ${atSec(pack, best.t)}.`, ids: [], extra: [rowCite("physio-ppeak-max", best.t, `Peak airway pressure ${best.value}`, pack)] };
}

function lowestSpo2Answer(pack: CasePack): Found {
  const best = minOf(pack.physio, "spo2");
  if (!best) return miss;
  return { answer: `Lowest SpO2 was ${best.value}% at ${atSec(pack, best.t)}.`, ids: [], extra: [rowCite("physio-spo2-min", best.t, `Lowest SpO2 ${best.value}%`, pack)] };
}

function tableAnswer(pack: CasePack): Found | null {
  const on = pack.milestones.find((item) => item.kind === "patient_on_table");
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
  if (!on && !off) return null;
  const parts = [on ? `The patient came onto the table at ${atSec(pack, on.t_rel_ms)}.` : "", off ? `The table was empty from ${atSec(pack, off.t_rel_ms)}.` : ""].filter(Boolean);
  const marks = [on, off].filter((item): item is NonNullable<typeof on> => Boolean(item));
  return { answer: parts.join(" "), ids: [], extra: marks.map((item) => rowCite(item.id, item.t_rel_ms, item.label, pack)) };
}

const countText = (items: { label: string; count: number }[], limit = 12) => {
  const shown = items.slice(0, limit).map((item) => `${item.label} ${item.count}`).join(", ");
  return items.length > limit ? `${shown} and ${items.length - limit} more kinds` : shown;
};

/** Alarms by label with counts from the device rows (contract 1.3 rows carry a priority), technical notices apart. */
function alarmRowsAnswer(pack: CasePack): Found | null {
  const alarms = pack.alarms ?? [];
  if (!alarms.length || !alarms.some((item) => item.priority)) return null;
  const counts = alarmCounts(alarms);
  const high = alarms.filter((item) => item.priority === "high").length;
  const open = alarms.filter((item) => item.still_active);
  const inops = alarmCounts(pack.inops ?? []);
  const text = [
    `${alarms.length} ${alarms.length === 1 ? "alarm" : "alarms"}: ${countText(counts)}.`,
    high ? `${high} of high priority.` : "",
    open.length ? `Still active at the end of the record: ${[...new Set(open.map((item) => item.label))].join(", ")}.` : "",
    inops.length ? `Technical notices: ${countText(inops)}.` : "",
  ].filter(Boolean).join(" ");
  const first = counts.slice(0, 4).flatMap((item) => item.ids.slice(0, 1));
  return { answer: text, ids: first };
}

const ARTERIAL_Q = /\barterial\b|\babp\b|\ba-?line\b|\binvasive\b/;
const BP_VALUE_Q = /blood pressure|\bbp\b|\bnibp\b|\bcuff\b|\bmap\b|mean arterial|systolic|diastolic/;
const BP_LOW_Q = /\b(lowest|minimum|min|nadir|worst|least|dropped to|low(?:er)?est)\b/;
const BP_HIGH_Q = /\b(highest|maximum|max|peak|top)\b/;
/** A question about pressure that is answered from the rows, not from a pressure alarm. Pressure around a block or closure keeps its own answers. */
const BP_BY_EVENT_Q = /spinal|epidural|block|\bcse\b|induction|clos(?:e|ure)|alarm/;

type PressureRow = { t: number; sys: number; dia: number; map: number | null };

/**
 * The pack builder's artefact rule for arterial pressure (contract 1.4): a row inside one of the monitor's IBP technical alarms, a mean >= 190 or < 30,
 * a systolic > 250, a diastolic > 180 or < 25, or a systolic <= diastolic is a flush or a zeroing, not a pressure. A single row that jumps away from
 * both neighbours in the same direction (one bucket) is a spike too.
 */
function arterialArtefact(row: PressureRow, ibp: { start: number; end: number }[]): boolean {
  if (ibp.some((span) => row.t >= span.start && row.t <= span.end)) return true;
  if (row.map !== null && (row.map >= 190 || row.map < 30)) return true;
  return row.sys > 250 || row.dia > 180 || row.dia < 25 || row.sys <= row.dia;
}

function withoutSpikes(rows: PressureRow[]): PressureRow[] {
  const JUMP = 40;
  const WINDOW_MS = 30_000;
  return rows.filter((row, at) => {
    const before = rows[at - 1];
    const after = rows[at + 1];
    if (!before || !after || row.t - before.t > WINDOW_MS || after.t - row.t > WINDOW_MS) return true;
    const spike = (key: "sys" | "dia") => (row[key] - before[key]) * (row[key] - after[key]) > 0 && Math.abs(row[key] - before[key]) > JUMP && Math.abs(row[key] - after[key]) > JUMP;
    return !(spike("sys") || spike("dia"));
  });
}

/** Arterial rows where the pack has them (artefacts, rows outside the plausibility bounds and single-bucket spikes left out), else the cuff rows. */
function pressureRows(pack: CasePack): { kind: "arterial" | "cuff"; rows: PressureRow[] } | null {
  // A monitor "lead off" span is not a flush or a zeroing: the numbers inside it are the pack's accepted readings (the pack range starts with them).
  const ibp = (pack.inops ?? []).filter((span) => /ibp|arterial|\babp\b|invasive|transducer/i.test(span.label) && !/lead.?off/i.test(span.label)).map((span) => ({ start: span.t_start, end: span.t_end }));
  const clean = cleanRows(pack.physio);
  const raw: PressureRow[] = clean.flatMap((c) => (c.art ? [{ t: c.t, sys: c.art.sys, dia: c.art.dia, map: c.art.map }] : []));
  const arterial = withoutSpikes(raw.filter((row) => !arterialArtefact(row, ibp)));
  if (arterial.length) return { kind: "arterial", rows: arterial };
  const cuff: PressureRow[] = clean.flatMap((c) => (c.cuff ? [{ t: c.t, sys: c.cuff.sys, dia: c.cuff.dia, map: c.cuff.map }] : []));
  return cuff.length ? { kind: "cuff", rows: cuff } : null;
}

const pressureText = (row: PressureRow) => `${row.sys}/${row.dia}${row.map !== null ? ` (mean ${row.map})` : ""}`;

/** Lowest, highest or overall arterial (else cuff) pressure, value and room-clock time, from the rows and never from an alarm. */
/** The mean pressure: from the arterial mean (else the cuff mean), range and last value with room-clock times; never from an alarm. */
const MAP_Q = /\bmap\b|mean (?:arterial )?(?:blood )?pressure/;
function meanPressureAnswer(pack: CasePack, q: string): Found | null {
  const found = pressureRows(pack);
  const rows = (found?.rows ?? []).filter((row) => row.map !== null);
  if (!found || !rows.length) return miss;
  const name = found.kind === "arterial" ? "arterial" : "cuff";
  let lowest = rows[0];
  let highest = rows[0];
  for (const row of rows) {
    if ((row.map as number) < (lowest.map as number)) lowest = row;
    if ((row.map as number) > (highest.map as number)) highest = row;
  }
  const last = rows[rows.length - 1];
  const cite = (id: string, row: PressureRow, label: string) => rowCite(id, row.t, `${label} mean ${row.map}`, pack);
  const low = BP_LOW_Q.test(q);
  const high = BP_HIGH_Q.test(q);
  if (low && !high) return { answer: `Lowest ${name} mean pressure was ${lowest.map} (${lowest.sys}/${lowest.dia}) at ${atSec(pack, lowest.t)}.`, ids: [], extra: [cite("physio-map-min", lowest, "Lowest")] };
  if (high && !low) return { answer: `Highest ${name} mean pressure was ${highest.map} (${highest.sys}/${highest.dia}) at ${atSec(pack, highest.t)}.`, ids: [], extra: [cite("physio-map-max", highest, "Highest")] };
  return {
    answer: `${name[0].toUpperCase()}${name.slice(1)} mean pressure was recorded from ${atSec(pack, found.rows[0].t)} to ${atSec(pack, last.t)}. Lowest ${lowest.map} at ${atSec(pack, lowest.t)}, highest ${highest.map} at ${atSec(pack, highest.t)}, last ${last.map} at ${atSec(pack, last.t)}.`,
    ids: [],
    extra: [cite("physio-map-min", lowest, "Lowest"), cite("physio-map-max", highest, "Highest")],
  };
}

/**
 * Plain vital-sign questions ("BP", "heart rate", "SpO2", "EtCO2", "respiratory rate", "temperature") are answered from the rows: lowest, highest
 * and last value with room-clock times, the plausibility bounds and the artefact rule applied; never from an alarm or a spoken line.
 * A question about an event, a time, an alarm or what was said keeps its own answer.
 */
type VitalKind = "bp" | "hr" | "spo2" | "etco2" | "rr" | "temp";
const VITAL_Q: [VitalKind, RegExp][] = [
  ["bp", /blood pressure|\bbp\b|\bnibp\b|\babp\b|\bcuff\b|arterial (?:blood )?pressure|\ba-?line\b|systolic|diastolic/],
  ["hr", /heart rate|\bhr\b|\bpulse\b|pulse rate/],
  ["spo2", /\bspo2\b|\bsp02\b|saturation|\bsats?\b|oxygen level/],
  ["etco2", /\betco2\b|end[- ]?tidal|\bco2\b/],
  ["rr", /respiratory rate|resp(?:iration)? rate|breathing rate|\brr\b/],
  ["temp", /\btemp(?:erature)?\b/],
];
const VITAL_NOT_PLAIN = /\b(when|after|before|during|while|since|why|who|said|say|told|mention\w*|spoke|spoken|discuss\w*|change[sd]?|held|varied|drop(?:ped)?|rose|fell|started|first|time)\b/;
type RowKind = Exclude<VitalKind, "bp"> | "pulse";
const VITAL_NAME: Record<RowKind, { name: string; unit: string }> = {
  pulse: { name: "SpO2 pulse rate", unit: " per minute" },
  hr: { name: "Heart rate", unit: " per minute" },
  spo2: { name: "SpO2", unit: "%" },
  etco2: { name: "EtCO2", unit: " mmHg" },
  rr: { name: "Respiratory rate", unit: " per minute" },
  temp: { name: "Temperature", unit: " °C" },
};

function singleVitalAnswer(pack: CasePack, kind: RowKind, low: boolean, high: boolean): Found {
  const clean = cleanRows(pack.physio);
  let rows: { t: number; v: number }[] = clean.flatMap((c) => (c[kind] != null ? [{ t: c.t, v: c[kind] as number }] : []));
  const { unit } = VITAL_NAME[kind];
  let name = VITAL_NAME[kind].name;
  if (kind === "hr" && !rows.length) {
    rows = clean.flatMap((c) => (c.pulse != null ? [{ t: c.t, v: c.pulse }] : []));
    if (rows.length) name = "Pulse rate";
  }
  if (!rows.length) return miss;
  let lowest = rows[0];
  let highest = rows[0];
  for (const row of rows) {
    if (row.v < lowest.v) lowest = row;
    if (row.v > highest.v) highest = row;
  }
  const last = rows[rows.length - 1];
  const cite = (id: string, row: { t: number; v: number }, label: string) => rowCite(id, row.t, `${label} ${name} ${row.v}`, pack);
  const x = (row: { v: number }) => `${row.v}${unit}`;
  if (low && !high) return { answer: `Lowest ${name} was ${x(lowest)} at ${atSec(pack, lowest.t)}.`, ids: [], extra: [cite(`physio-${kind}-min`, lowest, "Lowest")] };
  if (high && !low) return { answer: `Highest ${name} was ${x(highest)} at ${atSec(pack, highest.t)}.`, ids: [], extra: [cite(`physio-${kind}-max`, highest, "Highest")] };
  return {
    answer: `${name} was recorded from ${atSec(pack, rows[0].t)} to ${atSec(pack, last.t)}. Lowest ${x(lowest)} at ${atSec(pack, lowest.t)}, highest ${x(highest)} at ${atSec(pack, highest.t)}, last ${x(last)} at ${atSec(pack, last.t)}.`,
    ids: [],
    extra: [cite(`physio-${kind}-min`, lowest, "Lowest"), cite(`physio-${kind}-max`, highest, "Highest")],
  };
}

/** The word "pressure" on its own, or low pressure: a question about the patient's pressure, unless it is about the airway, the ventilator or the like. */
const PRESSURE_WORD = /\bpressures?\b|hypotens\w*/;
const PRESSURE_OTHER = /airway|peak|plateau|\bplat\b|ventilat|\bvent\b|insuffl|intracranial|\bicp\b|\bpeep\b|tourniquet|pneumo|oxygen|compress|dressing|bandage|sore|ulcer|injur|pack(?:ing)?\b|haemostas|hemostas/;
const HYPOTENSION_Q = /hypotens\w*|low (?:blood )?pressures?|pressure (?:was |is |went |got )?(?:low|dropp\w*)/;

/** 5-minute blocks (from the start of the patient window) whose median mean pressure is under 65: the starts, from the arterial rows, else the cuff. */
function lowPressureBlocks(pack: CasePack): { starts: number[]; kind: "arterial" | "cuff" } | null {
  const found = pressureRows(pack);
  if (!found) return null;
  const on = pack.milestones.find((item) => item.kind === "patient_on_table");
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
  const inWindow = on && off && off.t_rel_ms > on.t_rel_ms ? found.rows.filter((row) => row.t >= on.t_rel_ms && row.t <= off.t_rel_ms) : found.rows;
  const from = on && off && off.t_rel_ms > on.t_rel_ms ? on.t_rel_ms : (inWindow[0]?.t ?? 0);
  const blocks = new Map<number, number[]>();
  for (const row of inWindow) {
    const index = Math.floor((row.t - from) / 300000);
    blocks.set(index, [...(blocks.get(index) ?? []), row.map ?? Math.round((row.sys + 2 * row.dia) / 3)]);
  }
  const starts = [...blocks.entries()].sort((a, b) => a[0] - b[0]).filter(([, values]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) < 65;
  }).map(([index]) => from + index * 300000);
  return { starts, kind: found.kind };
}

function vitalRowsAnswer(pack: CasePack, q: string): Found | null {
  // The wordings "pressure" alone, trend and hypotension are routed to the rows for recorded cases; an authored (simulated) case keeps its own answers to them.
  const recorded = pack.manifest.flag === "real";
  if (BP_BY_EVENT_Q.test(q) || VITAL_NOT_PLAIN.test(q) || MAP_Q.test(q) || (!recorded && /trend/.test(q))) return null;
  const kinds = VITAL_Q.filter(([, pattern]) => pattern.test(q)).map(([kind]) => kind);
  if (recorded && !kinds.includes("bp") && PRESSURE_WORD.test(q) && !PRESSURE_OTHER.test(q)) kinds.unshift("bp");
  if (!kinds.length) return null;
  const low = BP_LOW_Q.test(q);
  const high = BP_HIGH_Q.test(q);
  const pulseOnly = /\bpulse\b/.test(q) && !/heart rate|\bhr\b/.test(q);
  const parts = kinds.map((kind) => (kind === "bp" ? pressureRowsAnswer(pack, q, true) ?? miss : kind === "rr" && !low && !high ? respiratoryAnswer(pack) : singleVitalAnswer(pack, kind, low, high)));
  if (pulseOnly && kinds.includes("hr")) {
    // The ECG heart rate named as such, with the pulse rate of the SpO2 probe where the rows hold it.
    const at = kinds.indexOf("hr");
    parts[at] = { ...parts[at], answer: parts[at].answer.replace(/^Heart rate/, "ECG heart rate") };
    const probe = singleVitalAnswer(pack, "pulse", low, high);
    if (probe.answer !== miss.answer && !/^SpO2 pulse rate/.test(parts[at].answer)) parts.splice(at + 1, 0, probe);
  }
  const held = parts.filter((part) => part.answer !== miss.answer);
  if (!held.length) return miss;
  if (recorded && HYPOTENSION_Q.test(q)) {
    const blocks = lowPressureBlocks(pack);
    if (blocks) {
      const shown = blocks.starts.slice(0, 8).map((t) => atSec(pack, t));
      const more = blocks.starts.length > shown.length ? ` and ${blocks.starts.length - shown.length} more` : "";
      const text = blocks.starts.length
        ? `${blocks.starts.length} ${blocks.starts.length === 1 ? "block" : "blocks"} of 5 minutes had a median ${blocks.kind} mean pressure under 65, starting at ${shown.join(", ")}${more}.`
        : `No block of 5 minutes had a median ${blocks.kind} mean pressure under 65.`;
      held.push({ answer: text, ids: [] });
    }
  }
  return { answer: held.map((part) => part.answer).join(" "), ids: [], extra: held.flatMap((part) => part.extra ?? []) };
}

function pressureRowsAnswer(pack: CasePack, q: string, plain = false): Found | null {
  if (MAP_Q.test(q) && !BP_BY_EVENT_Q.test(q)) return meanPressureAnswer(pack, q);
  const asksArterial = ARTERIAL_Q.test(q);
  const low = BP_LOW_Q.test(q);
  const high = BP_HIGH_Q.test(q);
  if (BP_BY_EVENT_Q.test(q) || !(plain || asksArterial || (BP_VALUE_Q.test(q) && (low || high)))) return null;
  const found = pressureRows(pack);
  if (!found) return asksArterial ? miss : null;
  if (asksArterial && found.kind !== "arterial") return miss;
  const { kind, rows } = found;
  const name = kind === "arterial" ? "arterial pressure" : "cuff pressure";
  let lowest = rows[0];
  let highest = rows[0];
  for (const row of rows) {
    if (row.sys < lowest.sys) lowest = row;
    if (row.sys > highest.sys) highest = row;
  }
  const last = rows[rows.length - 1];
  const cite = (id: string, row: PressureRow, label: string) => rowCite(id, row.t, `${label} ${row.sys}/${row.dia}`, pack);
  if (low && !high) return { answer: `Lowest ${name} was ${pressureText(lowest)} at ${atSec(pack, lowest.t)}.`, ids: [], extra: [cite("physio-bp-min", lowest, "Lowest pressure")] };
  if (high && !low) return { answer: `Highest ${name} was ${pressureText(highest)} at ${atSec(pack, highest.t)}.`, ids: [], extra: [cite("physio-bp-max", highest, "Highest pressure")] };
  return {
    answer: `${kind === "arterial" ? "Arterial" : "Cuff"} pressure was recorded from ${atSec(pack, rows[0].t)} to ${atSec(pack, last.t)}. Lowest ${pressureText(lowest)} at ${atSec(pack, lowest.t)}, highest ${pressureText(highest)} at ${atSec(pack, highest.t)}, last ${pressureText(last)} at ${atSec(pack, last.t)}.`,
    ids: [],
    extra: [cite("physio-bp-min", lowest, "Lowest pressure"), cite("physio-bp-max", highest, "Highest pressure")],
  };
}

function rowAnswer(pack: CasePack, q: string): Found | null {
  const pressure = pressureRowsAnswer(pack, q);
  if (pressure) return pressure;
  if (PEAK_Q.test(q) && !/blood|\bbp\b|nibp|arterial|abp/.test(q) && pack.physio.some((row) => row.ppeak !== null)) return peakPressureAnswer(pack);
  if (LOW_SPO2_Q.test(q) && pack.physio.some((row) => row.spo2 !== null)) return lowestSpo2Answer(pack);
  if (TABLE_Q.test(q) && /\b(on|onto|come|came|arriv\w*|brought|wheeled|off|left|leave|empty|out)\b/.test(q) && !/operating table|table[- ]?top/.test(q)) {
    const found = tableAnswer(pack);
    if (found) return found;
  }
  if (VENT_Q.test(q) && hasVentilator(pack.physio)) return ventilationAnswer(pack);
  if (ALARM.test(q) && !/capture gaps?/.test(q)) return alarmRowsAnswer(pack);
  return null;
}

/** Blood given to the patient: asked about by product, bags or units, never answered with the blood loss. */
const TRANSFUSION_Q = /transfus|\bprbc\b|\bprpc\b|\bprc\b|blood (?:bags?|units?|products?|component)|(?:bags?|units?) of blood|blood (?:was |were )?(?:given|given to|put|started)|any blood (?:given|given to)/;
const TRANSFUSION_EVENT = /transfus|\bprbc\b|\bprpc\b|\bprc\b|blood bank|bags? (?:had gone|of blood|were being)|units? of blood/i;

function transfusionAnswer(pack: CasePack): Found {
  const authored = packAnswer(pack, "transfusion");
  if (authored) return authored;
  const events = pack.events.filter((item) => /drugs\/fluids|blood/i.test(item.kind) && TRANSFUSION_EVENT.test(`${item.label} ${item.note}`));
  return events.length ? { answer: events.map((item) => (item.note || item.label).replace(/\s+$/, "")).join(" "), ids: events.map((item) => item.id) } : miss;
}

/** The saved note and the spoken blood loss for the question being answered (set by extractiveAnswer for the length of the call). */
let riskContext: RiskContext = {};

/** How sick, risk, apgar, ICU: the post-operative risk block. A return to theatre is answered with the time-adjusted score and the published reoperation figure. */
const REOPERATION_Q = /\b(?:return(?:ed|ing)?|go(?:ing)? back|come back|reoperat\w*|re-?operat\w*|re-?explor\w*|unplanned)\b.*\b(?:ot|theatre|theater|operating (?:room|theatre|theater)|surgery)\b|\bback to (?:ot|theatre|theater)\b|\bre-?operation\b/;
const RISK_Q = /how sick|\brisk(?:y|ier)?\b|apgar|\bsasa?\b|\bmsas\b|\bicu\b|intensive care|\bhdu\b|high dependency|step.?down|\bcomplication risk\b|\b(?:odds|chances?|likelihood|probability)\b.*\b(?:complication|problem|trouble|deteriorat\w*)|\bcomplications?\b|\bscore\b.*\b(?:surgery|operation)\b|\b(?:surgery|operation)\b.*\bscore\b|deteriorat\w*|watch(?:ed)? (?:her |him |them |the patient )?(?:closely|carefully)|closely (?:watched|monitored)/;

/** Where the patient went after surgery, from the record's bed transfer ("ICU, Bed 2 from 22:59"). */
const WHERE_Q = /\bwhere\b.*\b(?:patient|he|she|they|go|gone|went|taken|shifted|transferred|sent|now|after|post)\b|\b(?:which|what) (?:ward|bed|unit)\b|\bbed (?:number|no)\b|\b(?:shifted|transferred|shifting|transfer) to\b|\bafter (?:the )?(?:surgery|operation)\b.*\b(?:go|where|ward|icu)\b/;

function whereAnswer(pack: CasePack, q: string): Found | null {
  if (!WHERE_Q.test(q)) return null;
  const line = afterLine(pack);
  return line ? { answer: `${line}.`, ids: [] } : null;
}

/** A recorded case that shows the risk block (real, with vitals): its Case history answers about the inputs come from the block's own resolvers. */
const riskShown = (pack: CasePack) => pack.manifest.flag === "real" && pack.physio.length > 0;
const PRESSOR_Q = /\b(?:nor-?adrenaline|norepinephrine|nor ?ad|noradr\w*|adrenaline|epinephrine|vasopressin|pitressin|vasopressors?|pressors?|inotropes?)\b/;
const RED_CELL_Q = /\btransfus\w*|\bprbc\b|\bprpc\b|\bred (?:blood )?cells?\b|\bhow many (?:units?|bags?)\b|\b(?:units?|bags?) of (?:blood|prbc|red cells?)\b|\bblood\b.*\b(?:given|give|received|transfus\w*)\b/;
const LAB_Q = /\blabs?\b|\babg\b|\bapg\b|blood gas|\bhb\b|h(?:a)?emoglobin|lactate|sugar report/;
const DEST_Q = /\bwhere\b.*\b(?:go|gone|went|taken|shifted|transferred|sent|going)\b|\b(?:which|what) (?:ward|bed|unit)\b|\b(?:shifted|transferred) to\b/;

/** The Case history answers that must agree with the block and the header: ASA, the Wanderer inputs, blood loss, the destination. Null when the question is none of these. */
function nightInputAnswer(pack: CasePack, q: string): Found | null {
  if (!riskShown(pack) || SAID_Q.test(q)) return null;
  // A result asked for after surgery or still awaited is not the intra-operative lab input.
  if (LAB_Q.test(q) && (AFTER_OP.test(q) || /\bawait\w*|\bpending\b|still waiting/.test(q))) return null;
  if (/\basa\b|physical status/.test(q) && !RISK_Q.test(q)) {
    const asa = headerAsa(pack);
    return asa ? { answer: `${asa.text}${asa.source ? ` (${SOURCE_NAME[asa.source]})` : ""}.`, ids: [] } : miss;
  }
  if (DEST_Q.test(q) && !afterLine(pack)) return miss;
  const redCells = !/loss|lost|pressure/.test(q) && RED_CELL_Q.test(q);
  // The pack's own transfusion answer still answers a question worded "transfused".
  if (redCells && /transfus/.test(q) && packAnswer(pack, "transfusion")) return null;
  if (BLOOD_Q.test(q) && !redCells) {
    const fromPack = bloodDrainAnswer(pack, q);
    if (fromPack) return fromPack;
    const inputs = riskFor(pack, riskContext).inputs;
    const ebl = inputs.ebl;
    // Two or more different figures from the four sources: the range and the sources behind it.
    if (eblRangeStatement(inputs)) return { answer: `${eblRangeWords(inputs)}.`, ids: [] };
    return ebl ? { answer: `${eblWords(ebl.ml)}${SOURCE_NAME[ebl.source] ? ` (${SOURCE_NAME[ebl.source]})` : ""}.`, ids: [] } : miss;
  }
  const keys: string[] = [];
  if (PRESSOR_Q.test(q)) {
    if (/\bnor-?adrenaline|norepinephrine|nor ?ad\b|noradr\w*/.test(q)) keys.push("norepinephrine");
    else if (/\badrenaline|epinephrine/.test(q)) keys.push("epinephrine");
    else if (/vasopressin|pitressin/.test(q)) keys.push("vasopressin");
    else keys.push("norepinephrine", "epinephrine", "vasopressin");
  } else if (redCells) keys.push("eryUnits");
  else if (LAB_Q.test(q)) keys.push("labs");
  if (!keys.length) return null;
  const inputs = wandererFor(pack, riskContext)?.inputs.filter((item) => keys.includes(item.key) && item.held) ?? [];
  if (!inputs.length) return miss;
  const words = inputs.map((item) => {
    const when = [item.source ? SOURCE_NAME[item.source] : "", item.t !== undefined ? roomClock(pack, item.t, true) ?? clock(item.t) : ""].filter(Boolean).join(" ");
    return `${item.label}: ${item.text}${when ? ` (${when})` : ""}.`;
  });
  return { answer: words.join(" "), ids: [] };
}

function riskBlockAnswer(pack: CasePack, q: string): Found | null {
  const reoperation = REOPERATION_Q.test(q);
  if (!reoperation && !RISK_Q.test(q)) return null;
  const risk = riskFor(pack, riskContext);
  const icuQuestion = !reoperation && /\bicu\b|intensive care/.test(q);
  const icu = icuQuestion ? wandererFor(pack, riskContext) : null;
  const figure = (w: NonNullable<typeof icu>) => (w.ageMissing ? "Calculated chance of unplanned ICU admission: age not in the record." : `Calculated chance of unplanned ICU admission ${w.percent}.`);
  const wanderer = icu ? `${figure(icu)}${icu.notHeld.length ? ` Not in the record: ${icu.notHeld.join(", ")}.` : ""}` : "";
  let text: string | null;
  if (icu && risk.icuPlanned) text = riskAnswer(pack, risk, "icu", wanderer);
  else {
    text = riskAnswer(pack, risk, reoperation ? "reoperation" : "all");
    if (icu) text = `${figure(icu)}${text ? ` ${text}` : ""}${icu.notHeld.length ? ` Not in the record: ${icu.notHeld.join(", ")}.` : ""}`;
  }
  if (!text) return miss;
  const extra = reoperation ? [] : [
    ...(risk.inputs.map ? [rowCite("risk-map", risk.inputs.map.t, `Lowest MAP (5-minute median) ${medianWords(risk.inputs.map.value)}`, pack, 300000)] : []),
    ...(risk.inputs.hr ? [rowCite("risk-hr", risk.inputs.hr.t, `Lowest heart rate (5-minute median) ${medianWords(risk.inputs.hr.value)}`, pack, 300000)] : []),
  ];
  return { answer: text, ids: [], extra };
}

function answerFor(question: string, pack: CasePack): Found {
  const q = question.toLowerCase().trim();
  if (blame.test(q)) {
    // The record of what happened, with no judgement: answer the topic with the fault words taken out.
    const topic = q.replace(/who (is|was|are|were)?\s*(to )?(blame|at fault|responsible)( for)?|who (screwed|messed) up|\bblame( for)?\b|\bfault\b|responsible for|malpractice|negligen\w*|rate (the )?\w+|score (the )?\w+/g, " ").replace(/[?!.]/g, " ").trim();
    return topic.length > 3 && !blame.test(topic) ? answerFor(topic, pack) : miss;
  }
  if (NOT_HELD.test(q) || (AFTER_OP.test(q) && ANTIBIOTIC_Q.test(q) && !/\band\b|,/.test(q))) {
    const clauses = q.split(/\s+and\s+|[;,]\s*/).map((part) => part.trim()).filter(Boolean);
    if (NOT_HELD.test(q) && clauses.length > 1) {
      // Answer the topic the record has; say so for the other, in one reply.
      const kept: Found[] = [];
      const absent: string[] = [];
      for (const clause of clauses) {
        const match = clause.match(NOT_HELD);
        if (match) absent.push(`${match[0][0].toUpperCase()}${match[0].slice(1)}: ${miss.answer}`);
        else { const result = answerFor(clause, pack); if (result.answer !== miss.answer) kept.push(result); }
      }
      if (kept.length && absent.length) return { answer: [...kept.map((item) => item.answer), ...absent].join(" "), ids: [...new Set(kept.flatMap((item) => item.ids))], extra: kept.flatMap((item) => item.extra ?? []) };
      return miss;
    }
    if (NOT_HELD.test(q)) return miss;
    return afterOpAntibiotic(pack);
  }
  const where = whereAnswer(pack, q);
  if (where) return where;
  const nightInput = RISK_Q.test(q) ? null : nightInputAnswer(pack, q);
  if (nightInput) return nightInput;
  // The drain the OT note records answers the drain question before any other source.
  const noteDrain = recordDrain(pack);
  if (noteDrain && /\bdrain\b|leave in|left in|what did they leave|retained device/.test(q) && !SAID_Q.test(q) && !BLOOD_Q.test(q)) return { answer: `${noteDrain} (OT note).`, ids: [] };
  const riskBlock = riskBlockAnswer(pack, q);
  if (riskBlock) return riskBlock;
  // The pack's own answer to this very question (derived facts, role answers) comes first; rows answer only where the pack gives none.
  // That holds for the pressure and the blood questions (the ones whose rows carry flushes and zeroings); the other row answers keep their order.
  const plainVital = vitalRowsAnswer(pack, q);
  if (plainVital) return plainVital;
  const own = /pressure|\bbp\b|\bmap\b|arterial|transfus|blood/.test(q) ? questionAnswer(pack, question) : null;
  if (own) return own;
  if (TRANSFUSION_Q.test(q)) return transfusionAnswer(pack);
  const fromRows = rowAnswer(pack, q) ?? bloodDrainAnswer(pack, q);
  if (fromRows) return fromRows;
  if (RESP_Q.test(q)) return respiratoryAnswer(pack);
  const authored = questionAnswer(pack, question) ?? topicAnswers(pack, question);
  if (authored) return authored;
  const derived = pressureAfterBlock(pack, q) ?? blockTime(pack, q) ?? operationTimes(pack, q);
  if (derived) return derived;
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
    if (held) return { answer: `Airway: ${pac.airway}. Allergies: ${pac.allergies}. Comorbidities: ${pac.comorbidities}.`, ids: [] };
    // The PAC of the hospital record, when the pack has no role.json PAC: the parts it holds.
    const record = pacOf(pack)?.facts ?? null;
    const parts = record ? [record.airway ? `Airway: ${record.airway}.` : "", record.allergies.length ? `Allergies: ${record.allergies.join(", ")}.` : "", record.comorbidities.length ? `Comorbidities: ${record.comorbidities.join(", ")}.` : ""].filter(Boolean) : [];
    return parts.length ? { answer: parts.join(" "), ids: [] } : miss;
  }
  if (/\bpac\b|pre.?anaesth|asa\b/.test(q)) {
    const asa = pack.meta.asa?.trim();
    return !asa || /^not in this (pack|record)/i.test(asa)
      ? miss
      : { answer: `${asa} is recorded. Airway, allergies and comorbidities are not in the record.`, ids: [] };
  }
  if (/active orders?|orders? now|what.*orders?|post.?op.*(orders?|plan)|postoperative.*(orders?|plan)/.test(q)) {
    const orders = pack.role?.orders_now?.length ? pack.role.orders_now : recordOfMeta(pack.meta).otNote?.post_op_orders ?? [];
    return packAnswer(pack, "orders") ?? (orders.length ? { answer: `Orders now: ${orders.join("; ")}.`, ids: [] } : miss);
  }
  if (/\bdrain\b|leave in|left in|what did they leave|retained device/.test(q)) {
    const drain = drainEvent(pack);
    if (drain) return { answer: `${drain.label}.`, ids: [drain.id] };
    // A question about the drain is answered from facts. What was said about it is given only when the question asks for that.
    return SAID_Q.test(q) ? findRecord(pack, /\bdrain/i, null) ?? miss : miss;
  }
  if (/antibiotic|antimicrobial|cefazolin|\bcef\w*/.test(q)) {
    // Only medications that are antibiotics, or spoken lines that name one; always say which.
    const medications = (pack.meta.medications ?? []).filter((value) => typeof value === "string" && ANTIBIOTIC.test(value));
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
  // Words every question uses ("need", "bed", "patient") never pick a spoken line on their own.
  const stopwords = new Set(["need", "needs", "needed", "bed", "beds", "patient", "she", "her", "his", "him", "about", "after", "before", "could", "does", "from", "have", "there", "these", "this", "what", "when", "where", "which", "with", "were", "was", "the", "and", "for", "are", "any", "did", "who", "how", "why", "time", "tell", "give", "happened", "said", "say", "patient", "case", "record"]);
  const terms = [...new Set(q.split(/\W+/).filter((term) => term.length > 2 && !stopwords.has(term)))];
  const quiet = new Set(["noise", "social", "teaching"]);
  const passages = [
    ...pack.events.map((item) => ({ answer: item.note, id: item.id, text: `${item.label} ${item.note}` })),
    ...pack.clips.map((item) => ({ answer: item.note, id: item.id, text: `${item.title} ${item.note}` })),
    ...pack.timeline.map((item) => ({ answer: item.text, id: item.id, text: item.text })),
    ...(pack.transcript ?? []).filter((item) => !quiet.has(item.kind ?? "")).map((item) => ({ answer: `${speakerPrefix(item.role)}${englishText(item)}`, id: item.id, text: `${hasEnglish(item) ? item.text_en : ""} ${item.text}` })),
    ...pack.watchlist.map((item) => ({ answer: item.detail, id: item.source, text: `${item.title} ${item.detail}` })),
    ...pack.handoff.actions.map((answer) => ({ answer, id: "", text: answer })),
    ...(pack.meta.medications ?? []).filter((medication) => typeof medication === "string" && medication.trim()).map((medication) => ({ answer: `${medication} was given.`, id: "", text: medication })),
  ];
  const candidates = passages
    .map((passage) => ({ passage, score: terms.filter((term) => new RegExp(`\\b${term}`).test(passage.text.toLowerCase())).length }))
    // Floor: two content words, or one long one when that is all the question has. Weak overlap is "Not in the record."
    .filter(({ score }) => score >= Math.min(2, terms.length) && (terms.length > 1 || terms[0].length >= 6))
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);
  return candidates.length
    ? {
        answer: candidates.map(({ passage }) => passage.answer).join(" "),
        ids: candidates.map(({ passage }) => passage.id).filter(Boolean),
        generic: true,
      }
    : miss;
}

/** T+h:mm:ss on the case clock. */
function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `T+${Math.floor(seconds / 3600)}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
}

/**
 * Checklist item codes (T1..T7) are never shown. A run like "item T1 partial, T2 to T5 done, and T6 and T7 not heard" becomes
 * "5 of 7 items heard" (done and partial count as heard); the pack gives no item names.
 */
function itemCodes(text: string): string {
  const entry = /\bT(\d+)(?:\s*(?:to|-|–)\s*T(\d+))?((?:\s*(?:,|;|and)\s*T\d+)*)\s+(partial(?:ly)?|done|not heard|not done|heard|missed)\b/gi;
  const matches = [...text.matchAll(entry)];
  if (!matches.length) return text.replace(/\b(?:items?\s+)?T[1-9]\b/g, "").replace(/\s{2,}/g, " ");
  let total = 0;
  let heard = 0;
  for (const match of matches) {
    const first = Number(match[1]);
    const count = (match[2] ? Math.max(0, Number(match[2]) - first) + 1 : 1) + (match[3]?.match(/T\d+/gi)?.length ?? 0);
    total += count;
    if (!/not|missed/i.test(match[4])) heard += count;
  }
  const start = text.slice(0, matches[0].index).replace(/(?:per-item result:\s*)?(?:items?\s+)?$/i, "");
  const end = text.slice(matches[matches.length - 1].index! + matches[matches.length - 1][0].length);
  return `${start}${heard} of ${total} items heard${end}`;
}

/** No raw line ids and no provenance wording in an answer; the citations carry the source. */
function clean(text: string): string {
  return itemCodes(text)
    .replace(/(\b\d+\s+(?:[a-z-]+\s+){0,2}?)gap\(s\)/gi, (_all, lead: string) => `${lead}${/^1\s/.test(lead) ? "gap" : "gaps"}`)
    .replace(/\bgap\(s\)/gi, "gaps")
    .replace(/\s*Based on [^.]*\./g, "")
    .replace(/\s*\((?:[^)]*\b)?(?:r-t\d+|sv-\d+|ev-[a-z0-9-]+)\b[^)]*\)/gi, "")
    .replace(/\b(?:spoken )?lines? (?:r-t\d+|sv-\d+)\b[,]?/gi, "")
    .replace(/\b(?:r-t\d+|sv-\d+|ev-[a-z0-9-]+)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;])/g, "$1")
    .trim();
}

/** The routes' answer, and whether it came from the last-resort passage match (no named route answered). */
export function routedAnswer(question: string, pack: CasePack, context: RiskContext = {}): AssistantAnswer & { generic: boolean } {
  riskContext = context;
  let result: Found;
  try { result = answerFor(question, pack); } finally { riskContext = {}; }
  return {
    answer: clean(result.answer) || miss.answer,
    citations: [...result.ids.map((id) => cite(pack, id)).filter((item): item is Citation => Boolean(item)), ...(result.extra ?? [])],
    mode: "extractive",
    generic: result.generic === true,
  };
}

export function extractiveAnswer(question: string, pack: CasePack, context: RiskContext = {}): AssistantAnswer {
  const routed = routedAnswer(question, pack, context);
  return { answer: routed.answer, citations: routed.citations, mode: routed.mode };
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
