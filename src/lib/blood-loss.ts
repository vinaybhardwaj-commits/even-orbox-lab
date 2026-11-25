import type { CasePack } from "./case-types";
import { buildCandidates, recordFacts, resolveSheet } from "./note-agent/extras";
import { LOG_PREFIX, entryKey } from "./handover/interventions";
import { eblWords, lineOrigin, parseEblMl, rankFact, recordEbl, SOURCE_NAME, savedEbl, savedEblWords, type RiskContext, type RiskSource } from "./risk";

/**
 * Blood loss as four separate statements, never merged: what the surgeon estimates, what the anaesthetist estimates, what was heard in the room, and what other
 * case notes state. The screens show them as a range (the smallest to the largest figure) with the four sources beside it. Pure code: no model, no network.
 */

export type BloodSource = "surgeon" | "anaesthetist" | "heard" | "notes";

/** One source. `ml` is null when the source holds no figure; `words` are its words when it states the loss without one ("minimal"). */
export type BloodEntry = {
  source: BloodSource;
  ml: number | null;
  words: string | null;
  /** Epoch ms of the statement, when it has a time. */
  at: number | null;
  /** Where the figure (or the words) came from, as the screens name it ("Hospital OT note"). */
  from: string | null;
  /** Other distinct figures the same source gave (the figures heard before the latest one). */
  also?: number[];
  /** Reserved for the later step that says which figure is most accurate. Nothing reads it yet. */
  weight: null;
};

export const BLOOD_ORDER: BloodSource[] = ["surgeon", "anaesthetist", "heard", "notes"];
export const BLOOD_LABEL: Record<BloodSource, string> = { surgeon: "Surgeon", anaesthetist: "Anaesthetist", heard: "Heard in the room", notes: "Case notes" };

const held = (value: string | null | undefined): value is string => Boolean(value?.trim()) && !/^(?:not in this (?:pack|record)|none in pack)\.?$/i.test(value!.trim());
const ISO = /\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?/;
const timeIn = (source: string | null | undefined): number | null => { const ms = Date.parse(ISO.exec(source ?? "")?.[0] ?? ""); return Number.isFinite(ms) ? ms : null; };
const t0Of = (pack: Pick<CasePack, "manifest">) => Date.parse(pack.manifest.clock.t0);

const none = (source: BloodSource): BloodEntry => ({ source, ml: null, words: null, at: null, from: null, weight: null });

/** The surgeon's estimate: the saved Surgeon note (signed, else the hospital's note, else an unsigned draft), the OT note, the note seed, meta.ebl. */
function surgeonOf(pack: CasePack, context: RiskContext): BloodEntry {
  const { saved } = context;
  type Ebl = { ml: number; source: RiskSource };
  const fromSaved = savedEbl(saved);
  const savedAs = (signed: boolean): Ebl | null => (fromSaved ? { ml: fromSaved.ml, source: lineOrigin(signed, fromSaved.lineSource) } : null);
  const rec = recordEbl(pack);
  const seed = (pack.noteSeed?.items ?? []).filter((item) => item.slot === "blood_loss" && item.source === "ot_note").map((item) => { const ml = parseEblMl(item.value ?? item.text); return ml !== null ? { ml, source: "ot_note" as RiskSource } : null; }).find(Boolean) ?? null;
  const own = held(pack.meta.ebl) ? parseEblMl(pack.meta.ebl) : null;
  const hospital: Ebl | null = (rec?.source === "ot_note" ? { ml: rec.ml, source: "ot_note" as RiskSource } : null) ?? seed ?? (own !== null ? { ml: own, source: "ot_note" as RiskSource } : null);
  const picked = rankFact<Ebl>({ signed: saved?.signed ? savedAs(true) : null, hospital, draft: saved && !saved.signed ? savedAs(false) : null });
  // A saved line that states the loss in words only ("minimal") is kept as words; the figure, when another source of the surgeon side holds one, stays beside it.
  const said = saved && !fromSaved ? savedEblWords(saved) : null;
  const words = said && (saved?.signed || !hospital) ? { text: said.text, source: lineOrigin(saved?.signed, said.lineSource) } : null;
  const hospitalTime = hospital && rec?.source === "ot_note" && picked?.source === "ot_note" ? timeIn(pack.meta.record?.ebl_source) ?? timeIn(pack.meta.record?.ot_note?.source) : null;
  if (!picked && !words) return none("surgeon");
  const origin = picked ? picked.source : words!.source;
  return { source: "surgeon", ml: picked ? picked.ml : null, words: words ? words.text : null, at: hospitalTime, from: SOURCE_NAME[origin] || "Case record", weight: null };
}

/** The anaesthetist's estimate: the close-out total of the anaesthesia record, else its latest logged running total up to now, else the anaesthesia note. */
function anaesthetistOf(pack: CasePack): BloodEntry {
  const closeout = pack.anaesthesiaRecord?.lossMl;
  if (typeof closeout === "number" && Number.isFinite(closeout) && closeout >= 0) return { source: "anaesthetist", ml: Math.round(closeout), words: null, at: pack.anaesthesiaRecord?.at ? Date.parse(pack.anaesthesiaRecord.at) || null : null, from: "Anaesthesia record, close-out", weight: null };
  // The During tab states the loss as a running total ("Blood loss, total so far"): the latest entry up to now is the anaesthetist's figure.
  const logged = (pack.interventions ?? []).filter((item) => item.id.startsWith(LOG_PREFIX) && item.group === "loss" && entryKey(item.entry) === "estimated blood loss" && item.volume_ml !== undefined);
  const last = logged[logged.length - 1];
  if (last) return { source: "anaesthetist", ml: Math.round(last.volume_ml as number), words: null, at: t0Of(pack) + last.t_rel_ms, from: "Anaesthesia record", weight: null };
  const note = pack.meta.anaesthesia?.ebl;
  const ml = held(note) ? parseEblMl(note) : null;
  return ml !== null ? { source: "anaesthetist", ml, words: null, at: null, from: SOURCE_NAME.anaesthesia, weight: null } : none("anaesthetist");
}

/** What was said in the room: the latest figure is the entry, every other distinct figure heard is kept in `also`. */
function heardOf(pack: CasePack, context: RiskContext): BloodEntry {
  const latest = parseEblMl(context.spoken);
  if (latest === null) return none("heard");
  const resolved = resolveSheet(pack.manifest);
  const t0 = t0Of(pack);
  let at: number | null = null;
  const others: number[] = [];
  if (resolved) {
    const said = buildCandidates(resolved.sheet, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta)).filter((candidate) => candidate.slot === "blood_loss" && candidate.source !== "monitor" && !/\b(?:expected|anticipated|estimated|predicted|likely|planned|allowable)\b/i.test(candidate.text));
    for (const candidate of [...said].sort((a, b) => (b.t_rel_ms ?? 0) - (a.t_rel_ms ?? 0))) {
      const ml = parseEblMl(candidate.text);
      if (ml === null) continue;
      if (ml === latest && at === null && candidate.t_rel_ms !== null) at = t0 + candidate.t_rel_ms;
      else if (ml !== latest && !others.includes(ml)) others.push(ml);
    }
  }
  return { source: "heard", ml: latest, words: null, at, from: SOURCE_NAME.heard, ...(others.length ? { also: others } : {}), weight: null };
}

const LOSS_CLAUSE = /\b(?:blood loss|ebl|estimated blood)\b/i;
/** Other case notes: the progress and transfer notes of the record and any record fact with a source other than the OT note that states a blood loss. */
function notesOf(pack: CasePack): BloodEntry {
  const found: { ml: number; at: number | null; from: string }[] = [];
  const rec = recordEbl(pack);
  if (rec && rec.source !== "ot_note") found.push({ ml: rec.ml, at: timeIn(pack.meta.record?.ebl_source), from: SOURCE_NAME[rec.source] || "Case record" });
  for (const row of pack.meta.record?.course ?? []) {
    if ((row.kind !== "progress_note" && row.kind !== "transfer") || !row.text) continue;
    const at = Date.parse(row.at);
    for (const clause of row.text.split(/[.;\n]+/)) {
      if (!LOSS_CLAUSE.test(clause)) continue;
      const ml = parseEblMl(clause);
      if (ml !== null) found.push({ ml, at: Number.isFinite(at) ? at : null, from: row.kind === "transfer" ? "Transfer note" : "Progress note" });
    }
  }
  if (!found.length) return none("notes");
  // The latest statement is the entry (a record fact with no time ranks last); the other distinct figures are kept.
  const ordered = [...found].sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));
  const first = ordered[0];
  const others = [...new Set(ordered.slice(1).map((item) => item.ml).filter((ml) => ml !== first.ml))];
  return { source: "notes", ml: first.ml, words: null, at: first.at, from: first.from, ...(others.length ? { also: others } : {}), weight: null };
}

/** The four sources in the fixed order: Surgeon, Anaesthetist, Heard in the room, Case notes. Each appears once. */
export function bloodLossOf(pack: CasePack, context: RiskContext = {}): BloodEntry[] {
  return [surgeonOf(pack, context), anaesthetistOf(pack), heardOf(pack, context), notesOf(pack)];
}

export type BloodRange = { low: number; high: number; /** The sources that hold a figure, in the fixed order. */ entries: BloodEntry[] };

/** The range of the figures: the smallest to the largest among the sources that hold one. Null when none does. */
export function bloodRangeOf(entries: BloodEntry[]): BloodRange | null {
  const figures = entries.filter((entry) => entry.ml !== null);
  if (!figures.length) return null;
  const values = figures.map((entry) => entry.ml as number);
  return { low: Math.min(...values), high: Math.max(...values), entries: figures };
}

/** "150–400 mL", or "250 mL" when one figure or all are equal. */
export const rangeWords = (low: number, high: number): string => (low === high ? eblWords(low) : `${low}–${high} mL`);

/** The words of one source for the details row: its figure or its words or "Not recorded", with where it came from and its time. `stamp` words a time ("11 Nov 21:51"). */
export function entryWords(entry: BloodEntry, stamp: (ms: number) => string | null): string {
  const figure = entry.ml !== null ? eblWords(entry.ml) : null;
  const main = figure && entry.words ? `${entry.words}, ${figure}` : figure ?? entry.words ?? "Not recorded";
  if (figure === null && entry.words === null) return main;
  const when = entry.at !== null ? stamp(entry.at) : null;
  const more = entry.also?.length ? `; also ${entry.also.map(eblWords).join(", ")}` : "";
  return `${main}${more} (${[entry.from, when].filter(Boolean).join(", ")})`;
}

/** The four sources as lines for a details row, each "Surgeon: 400 mL (Hospital OT note, 11 Nov 21:51)". */
export function detailLines(entries: BloodEntry[], stamp: (ms: number) => string | null): string[] {
  return entries.map((entry) => `${BLOOD_LABEL[entry.source]}: ${entryWords(entry, stamp)}`);
}
