import type { CasePack } from "@/lib/case-types";
import { childAge, eblRangeWords, icuPlanned, outcomeSpan, percentSpan, riskFor, type RiskContext } from "@/lib/risk";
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
  entry<{ lo: number; hi: number; shared: boolean; percents: number[]; low: number | null }>({
    id: "T1",
    ratified: true,
    source: "Gawande 2007, Surgical Apgar Score",
    // Case end and SAS 0 to 4 (the lower end of the range when blood loss is a range).
    when: (pack, now, context = {}) => {
      if (!momentOf(pack, now).ended) return null;
      const risk = riskFor(pack, riskContextAt(pack, context));
      const out = outcomeSpan(risk);
      if (!out || out.lo > 4 || !out.percents.length) return null;
      return { lo: out.lo, hi: out.hi, shared: out.shared, percents: out.percents, low: out.low };
    },
    // One band at both ends: today's sentence. Two bands: the figure at each end, lower first; an end with no published figure is named, not filled in.
    line: (data) => data.shared
      ? `Major complication or death occurred in ${percentSpan(data.percents)} % of patients with ${data.lo === data.hi ? "this score" : "these scores"}. Plan a monitored bed.`
      : data.percents.length > 1
        ? `Major complication or death occurred in ${percentSpan(data.percents)} % of patients with these scores. Plan a monitored bed.`
        : `Surgical Apgar Score ${data.lo}–${data.hi}: major complication or death occurred in ${percentSpan(data.percents)} % of patients with a score of ${data.low !== null ? "4 or less" : "9 or more"}. Plan a monitored bed.`,
    basis: (data) => `Surgical Apgar Score ${data.lo === data.hi ? data.lo : `${data.lo}–${data.hi}`} of 10`,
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
  entry<{ ebl: number; words: string }>({
    id: "T4",
    ratified: true,
    source: "Gawande 2007, Surgical Apgar Score",
    // Blood loss over 1000 mL: the largest figure of the four sources.
    when: (pack, now, context = {}) => {
      const { inputs } = inputsAt(pack, now, context);
      const high = inputs.eblRange?.high ?? inputs.ebl?.ml ?? null;
      return high !== null && high > 1000 ? { ebl: high, words: eblRangeWords(inputs) ?? `${high} mL` } : null;
    },
    line: () => "Check haemoglobin.",
    basis: (data) => `Blood loss ${data.words}`,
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
