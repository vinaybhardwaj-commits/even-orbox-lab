import { HEDGE, isSummaryText, MAP_PHRASE, shorten } from "../summary-rules";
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
const aboutRecord = /\b(?:export|physio-only|monitor capture|record|data)\b/i;

/** The longest sentence of 20 words or fewer from the parts: the last parts fall away one at a time. Null when even the first part is too long. */
function fit(parts: string[]): string | null {
  for (let n = parts.length; n >= 1; n -= 1) {
    const sentence = `${upper(parts.slice(0, n).map(plain).join(", "))}.`;
    if (wordCount(sentence) <= 20) return sentence;
  }
  return null;
}

/**
 * The summary with no model: sentences built from the facts, in the order of the model summary.
 * 1 patient and operation. 2 airway and breathing. 3 circulation, blood loss and what was given. 4 what to watch and the plan.
 * A fact the screen does not hold gives no sentence. No semicolon; every sentence is 20 words or fewer; at most four sentences.
 */
export function ruleSummary(facts: HandoverFacts, clock: (t: number) => string, given: GivenView | null = null): string[] {
  const { z1, z2, z3, z4, z7, z8 } = facts;
  const row = (id: string) => given?.rows.find((item) => item.id === id)?.value ?? null;
  const out: (string | null)[] = [];

  // 1. Patient and operation.
  const who = [z1.age !== null ? `${z1.age} years` : "", z1.sex && z1.sex.length > 1 ? lower(z1.sex) : ""].filter(Boolean).join(", ");
  out.push(fit([aboutRecord.test(z1.operation) ? "" : z1.operation, who, z1.minutes !== null ? `${z1.minutes} minutes on the table` : ""].filter(Boolean)));

  // 2. Airway and breathing: off the machine, else the values on the machine, else the airway of the PAC.
  const values = (tiles: { label: string; value: string }[]) => tiles.filter((tile) => tile.label !== "EtCO₂").slice(0, 4).map((tile) => `${tile.label} ${tile.value}`);
  if (z3?.off) out.push(fit([`The patient is off the ventilator since ${z3.off.sinceClock}`, z2.airway ? `airway before surgery ${plain(z2.airway)}` : ""].filter(Boolean)));
  else if (z3?.tiles.length) out.push(fit([`Ventilator now ${values(z3.tiles).join(", ")}`]) ?? fit(values(z3.tiles).slice(0, 3)));
  else if (z2.airway) out.push(fit([`Airway before surgery ${plain(z2.airway)}`]));

  // 3. Circulation, blood loss and what was given.
  const circulation = [
    z4?.lowestMap ? `Lowest MAP ${MAP_PHRASE} ${z4.lowestMap.value} mmHg at ${clock(z4.lowestMap.t)}` : "",
    row("blood-loss") ? `blood loss ${row("blood-loss")}` : "",
    row("blood") ? `red cells given ${row("blood")}` : "",
    row("vasopressor") ? `${row("vasopressor")} vasopressor ${row("vasopressor") === "1" ? "bolus" : "boluses"}` : "",
  ].filter(Boolean);
  if (circulation.length) out.push(fit(circulation));

  // 4. What to watch and the plan, in one sentence: the action of each warning line, then where the patient is or goes.
  const actions = z7.lines.map((item) => plain(item.line.split(/(?<=[.!?])\s+/).pop() ?? "")).filter(Boolean);
  const place = z1.where ? `now in ${z1.where}${z1.whereSince ? ` since ${z1.whereSince}` : ""}` : z8.destination ? `destination ${z8.destination}` : "";
  const watch = actions.map((action, i) => (i === 0 ? action : lower(action))).join(" and ");
  const fourth = fit([watch, place].filter(Boolean));
  if (fourth) out.push(fourth);

  return out.filter((sentence): sentence is string => Boolean(sentence)).flatMap(shorten).filter((sentence) => !HEDGE.test(sentence) && !sentence.includes(";") && isSummaryText([sentence])).slice(0, MAX_SUMMARY);
}
