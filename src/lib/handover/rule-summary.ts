import { HEDGE, isSummaryText, MAP_PHRASE, shorten } from "../summary-rules";
import type { HandoverFacts } from "./facts";

/**
 * The summary row with no model: sentences built by rule from the zone facts, in the order of the model summary.
 * In theatre: airway, ventilation, lowest MAP, given and lost. After theatre: where, latest note, blood loss, red cells given, lowest MAP.
 * A fact the zones do not hold gives no sentence. Every sentence is 20 words or fewer.
 */
export function ruleSummary(facts: HandoverFacts, clock: (t: number) => string): string[] {
  const { z1, z2, z3, z4, z5 } = facts;
  const out: string[] = [];
  const mapLine = z4?.lowestMap ? `Lowest MAP ${MAP_PHRASE} ${z4.lowestMap.value} mmHg at ${clock(z4.lowestMap.t)}.` : null;
  const lossLine = z5.bloodLoss ? `Blood loss ${z5.bloodLoss}.` : null;
  const redLine = z5.blood ? `Red cells given ${z5.blood}.` : null;
  if (facts.course.length > 0) {
    const latest = facts.course[0];
    const first = latest.text.split(/\n+/).map((line) => line.trim()).find(Boolean) ?? "";
    out.push(z1.where ? `The patient is in ${z1.where}${z1.whereSince ? ` since ${z1.whereSince}` : ""}.` : "");
    out.push(first ? `Latest note, ${latest.at}: ${first.replace(/[.;:\s]+$/, "")}.` : "");
    out.push(lossLine ?? "", redLine ?? "", mapLine ?? "");
  } else {
    out.push(z2.airway ? `Airway before surgery: ${z2.airway.replace(/[.;:\s]+$/, "")}.` : "");
    if (z3?.off) out.push(`The patient is off the ventilator since ${z3.off.sinceClock}.`, `Last machine ventilation ${z3.off.lastClock}: ${z3.off.tiles.slice(0, 4).map((tile) => `${tile.label} ${tile.value}`).join(", ")}.`);
    else if (z3?.tiles.length) out.push(`Ventilator now: ${z3.tiles.slice(0, 4).map((tile) => `${tile.label} ${tile.value}`).join(", ")}.`);
    out.push(mapLine ?? "", lossLine ?? "", redLine ?? "");
  }
  return out.filter(Boolean).flatMap(shorten).filter((sentence) => !HEDGE.test(sentence) && isSummaryText([sentence])).slice(0, 6);
}
