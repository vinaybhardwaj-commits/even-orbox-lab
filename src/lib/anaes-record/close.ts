// The close-out of the anaesthesia record: what the page proposes for the four times and the four totals, the orders as words, the recovery score.
// Read only over the pack and the record; nothing here writes.

import type { GivenView } from "@/lib/handover/given";
import { entryKey, type Intervention } from "@/lib/handover/interventions";
import { activeEntries, isLogged, SCORE_KEYS, type AnaesRecord } from "./model";
import { nameWords } from "./vocab";

export type TimeKey = "anaes_start" | "anaes_end" | "surgery_start" | "surgery_end";
export type TotalKey = "crystalloid" | "blood" | "urine" | "loss";
export type TimeProposal = { ms: number; source: string } | null;
export type TotalProposal = { value: number | null; text: string; source: string };

export const TIME_LABEL: Record<TimeKey, string> = { anaes_start: "Anaesthesia start", anaes_end: "Anaesthesia end", surgery_start: "Surgery start", surgery_end: "Surgery end" };
export const TOTAL_LABEL: Record<TotalKey, string> = { crystalloid: "Crystalloid", blood: "Blood products", urine: "Urine", loss: "Blood loss" };

/** The first logged entry of the record for an event or surgical entry, as case ms. */
function loggedAt(items: Intervention[], group: string, entry: string): number | null {
  const found = items.filter((item) => isLogged(item) && item.group === group && entryKey(item.entry) === entry).sort((a, b) => a.t_rel_ms - b.t_rel_ms)[0];
  return found ? found.t_rel_ms : null;
}

/**
 * The four times, each proposed from the record and the capture: a logged event first, else the page's own time.
 * `page` holds the times the page works out: induction, incision, ventilator off and case end (case ms; null when it has none).
 */
export function proposeTimes(items: Intervention[], page: { induction: number | null; incision: number | null; ventilatorOff: number | null; caseEnd: number }): Record<TimeKey, TimeProposal> {
  const pick = (...choices: ({ ms: number | null; source: string })[]): TimeProposal => { const hit = choices.find((choice) => choice.ms !== null); return hit ? { ms: hit.ms as number, source: hit.source } : null; };
  return {
    anaes_start: pick({ ms: loggedAt(items, "event", "anaesthesia start"), source: "Anaesthesia log" }, { ms: loggedAt(items, "event", "induction"), source: "Anaesthesia log, Induction" }, { ms: page.induction, source: "Induction time of the page" }),
    anaes_end: pick({ ms: loggedAt(items, "event", "anaesthesia end"), source: "Anaesthesia log" }, { ms: page.ventilatorOff, source: "Ventilator off, from the capture" }, { ms: page.caseEnd, source: "Case end of the page" }),
    surgery_start: pick({ ms: loggedAt(items, "event", "surgery start"), source: "Anaesthesia log" }, { ms: loggedAt(items, "surgical", "incision"), source: "Anaesthesia log, Incision" }, { ms: page.incision, source: "Incision time of the page" }),
    surgery_end: pick({ ms: loggedAt(items, "event", "surgery end"), source: "Anaesthesia log" }, { ms: page.caseEnd, source: "Case end of the page" }),
  };
}

/** A figure in a row value of the Given and lost column ("1800 mL", "1.2 litres", "2 units"): the number, in mL for a volume. Null when none. */
export function figureOf(value: string): number | null {
  const m = /(-?\d+(?:\.\d+)?)\s*(litres?|liters?|l\b|ml|units?)?/i.exec(value);
  if (!m) return null;
  const n = Number(m[1]);
  return /^l/i.test(m[2] ?? "") ? Math.round(n * 1000) : n;
}

/** The four totals as the page states them at the end of the case (`given` is the Given and lost view at that time), each with its source named. */
export function proposeTotals(given: GivenView): Record<TotalKey, TotalProposal> {
  const row = (id: string) => given.rows.find((item) => item.id === id);
  const one = (id: string, empty: string): TotalProposal => {
    const r = row(id);
    return r ? { value: figureOf(r.value), text: r.value, source: r.source ?? "As the page states it" } : { value: null, text: empty, source: "" };
  };
  const units = ["blood", "plasma", "platelets"].flatMap((id) => { const r = row(id); const n = r ? figureOf(r.value) : null; return r && n !== null ? [{ label: r.label.replace(/ given$/, "").toLowerCase(), n }] : []; });
  const bloodText = units.map((u) => `${u.label} ${u.n} ${u.n === 1 ? "unit" : "units"}`).join(", ");
  return {
    crystalloid: one("crystalloid", "No figure on the page"),
    blood: units.length ? { value: units.reduce((sum, u) => sum + u.n, 0), text: bloodText, source: "The page's rows" } : { value: null, text: "No figure on the page", source: "" },
    urine: one("urine", "No figure on the page"),
    loss: one("blood-loss", "No figure on the page"),
  };
}

// ---- recovery score ---------------------------------------------------------------------------------------------------

export const SCORE_WORDS: Record<(typeof SCORE_KEYS)[number], { label: string; options: [string, string, string] }> = {
  activity: { label: "Activity", options: ["Cannot move", "Moves two limbs", "Moves four limbs"] },
  respiration: { label: "Respiration", options: ["Apnoeic", "Dyspnoea or limited", "Breathes deeply, coughs"] },
  circulation: { label: "Circulation", options: ["BP off by over 50 %", "BP off by 20 to 50 %", "BP within 20 %"] },
  consciousness: { label: "Consciousness", options: ["Not responding", "Wakes on calling", "Fully awake"] },
  saturation: { label: "Oxygen saturation", options: ["Under 90 % with oxygen", "Needs oxygen for over 90 %", "Over 92 % on air"] },
  pain: { label: "Pain", options: ["Severe", "Moderate", "None or mild"] },
};
export const DISCHARGE_RULE = "Discharge if score 10 or more";

export const scoreTotal = (score: AnaesRecord["closeout"]["score"]): number | null => (score && SCORE_KEYS.every((key) => score[key] !== undefined) ? SCORE_KEYS.reduce((sum, key) => sum + (score[key] as number), 0) : null);

// ---- recovery orders --------------------------------------------------------------------------------------------------

export const DRUG_ORDER_KEYS = [["analgesic", "Analgesic"], ["antibiotic", "Antibiotic"], ["thrombo", "Thromboprophylaxis"], ["antiemetic", "Anti-emetic"], ["other", "Other drugs"]] as const;
export type DrugOrder = { drug?: string; dose?: string; route?: string; freq?: string };

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");

/** The orders as plain lines for the page: "Analgesic: paracetamol 1 g, IV, every 8 hours". */
export function ordersLines(orders: Record<string, unknown> | undefined): string[] {
  if (!orders) return [];
  const out: string[] = [];
  for (const [key, label] of DRUG_ORDER_KEYS) {
    const rows = Array.isArray(orders[key]) ? (orders[key] as DrugOrder[]) : orders[key] && typeof orders[key] === "object" ? [orders[key] as DrugOrder] : [];
    for (const row of rows) {
      const drug = clean(row.drug);
      if (!drug) continue;
      out.push(`${label}: ${[`${nameWords(drug)}${clean(row.dose) ? ` ${clean(row.dose)}` : ""}`, clean(row.route), clean(row.freq)].filter(Boolean).join(", ")}`);
    }
  }
  if (clean(orders.fluids)) out.push(`Fluids: ${clean(orders.fluids)}`);
  const feeding = [clean(orders.nbm) ? `nil by mouth for ${clean(orders.nbm)} hours` : "", clean(orders.liquids) ? `liquids from ${clean(orders.liquids)}` : "", clean(orders.food) ? `food from ${clean(orders.food)}` : ""].filter(Boolean);
  if (feeding.length) out.push(`Feeding: ${feeding.join("; ")}`);
  if (clean(orders.o2)) out.push(`Oxygen: ${clean(orders.o2)} L/min${clean(orders.o2dev) ? ` by ${clean(orders.o2dev)}` : ""}`);
  if (clean(orders.vitals)) out.push(`Vitals every ${clean(orders.vitals)}`);
  if (clean(orders.mobilise)) out.push(`Mobilisation at ${clean(orders.mobilise)}`);
  if (clean(orders.other)) out.push(clean(orders.other));
  return out;
}

/** What "Plan and open items" gains from the record: the recovery orders set and the score line. Null parts are left out. */
export function recordPlan(record: AnaesRecord): { orders: { title: string; lines: string[] } | null; score: string | null } {
  const lines = ordersLines(record.closeout.orders);
  const total = scoreTotal(record.closeout.score);
  const state = record.signed ? "signed" : "not signed";
  return {
    orders: lines.length ? { title: `Recovery orders (Anaesthesia record, ${state})`, lines } : null,
    score: total !== null ? `Recovery score ${total} of 12 (Anaesthesia record, ${state}). ${DISCHARGE_RULE}.` : null,
  };
}

/** Entries of the log that name a heard line: "heard:<id>". */
export const heardIds = (record: AnaesRecord): Set<string> => new Set(activeEntries(record).flatMap((entry) => (entry.from?.startsWith("heard:") ? [entry.from.slice(6)] : [])));
