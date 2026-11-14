import type { CasePack } from "@/lib/case-types";
import { childAge, icuPlanned, riskFor, type RiskContext } from "@/lib/risk";
import { THRESHOLD, wandererFor } from "@/lib/wanderer";
import { inputsAt, minutesUnder65Exact, momentOf, packAsOf, riskContextAt } from "./asof";

// Recommendation lines of the Watch zone. Seeded from .bc/triggers-draft.json. V ratified T1 to T4 on 13 Nov 2026.
// An entry with ratified: false never shows, except on the /dev route with ?draft=1.

/** T3: minutes with MAP under 65, in total, from which the line shows (V, 13 Nov 2026). */
export const MAP_UNDER_65_MINUTES = 10;

export type Trigger<D = unknown> = {
  id: string;
  ratified: boolean;
  source: string;
  /** The data that fires the line, or null when it does not fire at `now`. */
  when: (pack: CasePack, now: number, context?: RiskContext) => D | null;
  line: (data: D) => string;
  /** The data that triggered the line, in words, shown under it. */
  basis: (data: D) => string;
};

const entry = <D,>(item: Trigger<D>) => item as Trigger;

export const TRIGGERS: Trigger[] = [
  entry<{ sas: number; percent: number }>({
    id: "T1",
    ratified: true,
    source: "Gawande 2007, Surgical Apgar Score",
    // Case end and SAS 0 to 4.
    when: (pack, now, context = {}) => {
      if (!momentOf(pack, now).ended) return null;
      const risk = riskFor(pack, riskContextAt(pack, context));
      if (!risk.sas || risk.sas.total > 4 || !risk.band?.complication) return null;
      return { sas: risk.sas.total, percent: risk.band.complication.percent };
    },
    line: (data) => `Surgical Apgar Score is ${data.sas}. Major complication or death occurred in ${data.percent} % of such patients. Plan a monitored bed.`,
    basis: (data) => `Surgical Apgar Score ${data.sas} of 10`,
  }),
  entry<{ p: string }>({
    id: "T2",
    ratified: true,
    source: "Wanderer 2013, doi 10.1097/ALN.0b013e31829ce8fd",
    // Case end, no ICU bed planned, probability 5 % or more.
    when: (pack, now, context = {}) => {
      if (!momentOf(pack, now).ended || icuPlanned(pack)) return null;
      const icu = wandererFor(pack, riskContextAt(pack, context));
      if (!icu || icu.ageMissing || icu.p < THRESHOLD) return null;
      return { p: (icu.p * 100).toFixed(1) };
    },
    line: (data) => `Calculated chance of unplanned ICU admission is ${data.p} %. Tell the ICU team before the patient leaves theatre.`,
    basis: (data) => `Calculated chance ${data.p} %`,
  }),
  entry<{ min: number }>({
    id: "T3",
    ratified: true,
    source: "Salmasi 2017, doi 10.1097/ALN.0000000000001432 (MAP under 65 is related to kidney and myocardial injury, longer is worse)",
    // MAP under 65 for N minutes or more in total, N = MAP_UNDER_65_MINUTES.
    when: (pack, now) => {
      const view = packAsOf(pack, now);
      // The measured minutes are compared as they are; the screen rounds them.
      const min = minutesUnder65Exact(view, momentOf(pack, now));
      return min !== null && min >= MAP_UNDER_65_MINUTES ? { min } : null;
    },
    line: (data) => `MAP was under 65 for ${Math.round(data.min)} minutes. Check urine output and creatinine.`,
    basis: (data) => `${Math.round(data.min)} minutes of measured MAP under 65 mmHg`,
  }),
  entry<{ ebl: number }>({
    id: "T4",
    ratified: true,
    source: "Gawande 2007, Surgical Apgar Score",
    // Blood loss over 1000 mL.
    when: (pack, now, context = {}) => {
      const { inputs } = inputsAt(pack, now, context);
      return inputs.ebl && inputs.ebl.ml > 1000 ? { ebl: inputs.ebl.ml } : null;
    },
    line: (data) => `Blood loss is ${data.ebl} mL. Check haemoglobin.`,
    basis: (data) => `Blood loss ${data.ebl} mL`,
  }),
];

/** The lines that fire at `now`. Unratified entries are returned only when `draft` is true. */
export function firedTriggers(pack: CasePack, now: number, context: RiskContext = {}, draft = false): { id: string; line: string; basis: string }[] {
  // T1 to T4 apply to patients aged 16 or more, the rule of the scores: under 16 no warning line.
  if (childAge(pack) !== null) return [];
  return TRIGGERS.filter((item) => item.ratified || draft).flatMap((item) => {
    const data = item.when(pack, now, context);
    return data === null ? [] : [{ id: item.id, line: item.line(data), basis: item.basis(data) }];
  });
}
