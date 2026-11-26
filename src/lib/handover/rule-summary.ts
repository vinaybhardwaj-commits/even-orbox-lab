import { HEDGE, isSummaryText, shorten } from "../summary-rules";
import type { HandoverFacts } from "./facts";
import type { GivenView } from "./given";

/** A spoken handover is four sentences at most, in this order. */
export const SUMMARY_ORDER = ["patient and operation", "airway and breathing", "circulation, blood loss and what was given", "what to watch and the plan"] as const;
export const MAX_SUMMARY = 4;

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A text as one clause: no end mark, no sentence break, no semicolon inside. */
const plain = (text: string) => text.replace(/[.;:\s]+$/, "").replace(/[.;]\s+/g, ", ");
/** What the screen shows about the record or the data is not said about the patient. */
export const aboutRecord = /\b(?:export|physio-only|monitor capture|record|data)\b/i;

/** All the parts in one sentence of 20 words or fewer, or null. */
function fitAll(parts: string[]): string | null {
  const sentence = `${upper(parts.map(plain).join(", "))}.`;
  return parts.length && wordCount(sentence) <= 20 ? sentence : null;
}

/** The longest sentence of 20 words or fewer from the parts: the last parts fall away one at a time. Null when even the first part is too long. */
function fit(parts: string[]): string | null {
  for (let n = parts.length; n >= 1; n -= 1) {
    const sentence = `${upper(parts.slice(0, n).map(plain).join(", "))}.`;
    if (wordCount(sentence) <= 20) return sentence;
  }
  return null;
}

export type SummaryContext = { /** The mean pressure on the monitor at the cursor. */ mapNow?: number | null; /** The day of the operation, "11 Nov". */ date?: string | null; /** A case that is not general: its technique and block as one clause ("Spinal at 17:05, block to T8, Bromage 3"); it takes the place of the ventilator sentence, or is added to it when `techniqueAdds` (the ventilator ran). */ technique?: string | null; techniqueAdds?: boolean };

/**
 * The summary with no model, as a doctor says it. In theatre:
 * "34-year-old man, <operation>, 90 minutes on the table. On the ventilator, VCV, FiO₂ 52 %, EtCO₂ 26. MAP 81 now, lowest 60 at 19:22, blood loss 1200 mL, 2 units of red cells given. Check haemoglobin, for ICU."
 * After theatre: "<age>-year-old woman, <operation> on <date>, now in <ward and bed>. Off the ventilator since 21:35. Lowest MAP 60 at 19:22, blood loss 1800 mL, 2 units of red cells. Check haemoglobin."
 * A fact the screen does not hold leaves its words out. No semicolon; every sentence is 20 words or fewer; four sentences at most.
 */
export function ruleSummary(facts: HandoverFacts, clock: (t: number) => string, given: GivenView | null = null, context: SummaryContext = {}): string[] {
  const { z1, z2, z3, z4, z7, z8 } = facts;
  const after = facts.course.length > 0;
  const row = (id: string) => given?.rows.find((item) => item.id === id)?.value ?? null;
  const tile = (label: string) => (z3?.off ? z3.off.tiles : z3?.tiles ?? []).find((item) => item.label === label)?.value ?? null;
  const out: (string | null)[] = [];

  // 1. Patient and operation: always the first sentence. A long operation is cut at a word boundary, never dropped; a pack with no operation says who and how long the monitor ran.
  // Under 16 a boy or a girl, from 16 a man or a woman.
  const child = z1.age !== null && z1.age < 16;
  const sex = /^(?:m|male|man|boy)$/i.test(z1.sex ?? "") ? (child ? "boy" : "man") : /^(?:f|female|woman|girl)$/i.test(z1.sex ?? "") ? (child ? "girl" : "woman") : "patient";
  const who = z1.age !== null ? `${z1.age}-year-old ${sex}` : z1.sex && sex !== "patient" ? sex : "";
  const operation = aboutRecord.test(z1.operation) ? "" : plain(z1.operation).split(/\s+/).slice(0, 12).join(" ");
  const place = z1.where ? `now in ${z1.where}` : "";
  const opDate = `${operation}${operation && context.date ? ` on ${context.date}` : ""}`;
  // A pack with no table-on time says the same words: its minutes run from the first monitor row.
  const minutes = z1.minutes !== null ? `${z1.minutes} minutes on the table` : z1.monitorMinutes !== null ? `${z1.monitorMinutes} minutes on the table` : "";
  const label = !who && !operation && z1.patient && z1.patient.length <= 24 ? z1.patient : "";
  const first = after
    ? fitAll([who || label, opDate, place].filter(Boolean)) ?? fitAll([who || label, operation, place].filter(Boolean)) ?? fitAll([who || label, place].filter(Boolean)) ?? fit([who || label, opDate].filter(Boolean))
    : fit([who || label, operation, minutes].filter(Boolean));
  out.push(first ?? "A patient in theatre.");

  // 2. Airway and breathing.
  // A technique clause takes the place of the ventilator sentence when no ventilator ran; when one did, it joins the ventilator sentence.
  const lead = context.technique && context.techniqueAdds ? [context.technique] : [];
  if (context.technique && !context.techniqueAdds) out.push(fit([context.technique]));
  else if (z3?.off) out.push(fit([...lead, `${lead.length ? "off" : "Off"} the ventilator since ${z3.off.sinceClock}`]));
  else if (z3?.tiles.length) {
    const mode = tile("Mode");
    const fio2 = tile("FiO₂");
    const etco2 = tile("EtCO₂");
    out.push(fit([...lead, `${lead.length ? "on" : "On"} the ventilator${mode ? `, ${mode}` : ""}`, fio2 ? `FiO₂ ${fio2.replace(/\s*%$/, "")} %` : "", etco2 ? `EtCO₂ ${etco2.replace(/\s*mmHg$/, "")}` : ""].filter(Boolean)));
  } else if (context.technique) out.push(fit([context.technique]));
  else if (z2.airway) out.push(fit([`Airway before surgery ${plain(z2.airway)}`]));

  // 3. Circulation, blood loss and what was given.
  const loss = given?.rows.find((item) => item.id === "blood-loss")?.range ?? row("blood-loss");
  const cells = row("blood");
  const circulation = [
    !after && context.mapNow != null ? `MAP ${context.mapNow} now` : "",
    z4?.lowestMap ? `${after || context.mapNow == null ? "Lowest MAP" : "lowest"} ${z4.lowestMap.value} at ${clock(z4.lowestMap.t)}` : "",
    loss ? `blood loss ${loss}` : "",
    cells ? `${cells.replace(/\bunits?\b/, (m) => (m === "unit" ? "unit" : "units"))} of red cells${after ? "" : " given"}` : "",
  ].filter(Boolean);
  // A sentence of MAP alone is too short to stand: it says what it is.
  if (circulation.length === 1 && /^MAP \d+ now$/.test(circulation[0])) circulation[0] = `The MAP is ${context.mapNow} now`;
  if (circulation.length) out.push(fit(circulation));

  // 4. What to watch and the plan.
  const actions = z7.lines.map((item) => plain(item.line.split(/(?<=[.!?])\s+/).pop() ?? "")).filter(Boolean);
  const watch = actions.map((action, i) => (i === 0 ? action : lower(action))).join(" and ");
  const plan = !after && z8.destination ? `for ${z8.destination}` : "";
  const fourth = fit([watch, plan].filter(Boolean));
  if (fourth) out.push(fourth);

  return out.filter((sentence): sentence is string => Boolean(sentence)).flatMap(shorten).filter((sentence) => !HEDGE.test(sentence) && !sentence.includes(";") && isSummaryText([sentence])).slice(0, MAX_SUMMARY);
}
