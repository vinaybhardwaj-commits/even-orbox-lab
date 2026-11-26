// What one tap of the During tab writes, as pure functions. The page and the knob both build their entry bodies here, so no rule has a second copy.
// Moved out of components/handover/record/during-tab.tsx without a change of behaviour (bodies.test.mjs compares the output with the old code).

import { activeEntries, airwayTypeOf, techniquesOf, toIntervention, type AnaesRecord, type RecEntry } from "./model";
import { lineOf } from "@/lib/handover/interventions";
import { drugClass, nameWords, saneTray, TRAY_PRESETS, trayKeyOf, type TrayItem } from "./vocab";
import type { TechniqueView } from "./technique";

/** The tray of this case: the confirmed card, else the preset of the technique (shown as presets), then the drugs added with "+ Drug". */
export function trayOf(ctx: { record: AnaesRecord; tech?: Pick<TechniqueView, "names"> }): { items: TrayItem[]; confirmed: boolean } {
  const card = ctx.record.setup.tray;
  // The Set-up technique first; with none, the technique the pack or the booking names (a spinal case opens on the spinal tray, a local case on the local tray).
  // `tech` is the page's view of the case; a caller without it (the knob menu) reads the record alone.
  const techniques = techniquesOf(ctx.record).length ? techniquesOf(ctx.record) : ctx.tech?.names ?? [];
  // A stored item that is not a drug with a name, a dose and a unit is left out, so a damaged card can never stop the page.
  const base = card && Array.isArray(card.data.items) ? saneTray(card.data.items) : TRAY_PRESETS[trayKeyOf(techniques)];
  const extra = saneTray(ctx.record.extra_tray).filter((item) => !base.some((held) => held.name === item.name && held.unit === item.unit));
  return { items: [...base, ...extra], confirmed: Boolean(card) };
}

/** The last airway entry that put an airway in, when nothing took it out after it. */
export function airwayStanding(record: Parameters<typeof activeEntries>[0]): RecEntry | undefined {
  const last = [...activeEntries(record)].filter((entry) => entry.group === "airway").sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];
  return last && (last.entry === "intubation" || last.entry === "lma_in") ? last : undefined;
}

/** The words of an entry as the page reads them. */
export const entryLine = (entry: RecEntry, t0: string) => { const item = toIntervention(entry, t0); return item ? lineOf(item) : entry.entry; };

/** The newest entry of a kind that stands (by time); undefined when none. */
export const lastStanding = (record: AnaesRecord, match: (entry: RecEntry) => boolean): RecEntry | undefined => [...activeEntries(record)].filter(match).sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];

/** The tourniquet is up when the last tourniquet entry is "up". */
export const tourniquetIsUp = (record: AnaesRecord): boolean => {
  const last = lastStanding(record, (entry) => entry.entry === "tourniquet_up" || entry.entry === "tourniquet_down");
  return last?.entry === "tourniquet_up";
};

/** The two airway buttons of the Events row. `entry` null: the page opens a form that asks what goes in or comes out. */
export type AirwayButton = { label: string; entry: string | null };
export function airwayButtons(record: AnaesRecord, tech?: Pick<TechniqueView, "neuraxial" | "block" | "sedation" | "localOnly" | "general">): { in: AirwayButton | null; out: AirwayButton | null } {
  const airwayType = airwayTypeOf(record);
  const tube = airwayType === "tracheal tube";
  const lma = airwayType === "laryngeal mask";
  // Face mask, cannula, oxygen mask and none have neither button. With no Airway card the buttons ask what goes in or comes out.
  // A case that is not general (spinal, block, sedation, local) with no airway card has no airway buttons either, until an airway goes in.
  const noAirwayCase = Boolean(tech && (tech.neuraxial || tech.block || tech.sedation || tech.localOnly) && !tech.general && airwayType === "");
  const hideAirway = noAirwayCase || ["none", "face mask", "nasal cannula", "simple oxygen mask", "non-rebreather mask"].includes(airwayType);
  const wentIn = airwayStanding(record)?.entry;
  const inButton: AirwayButton | null = hideAirway ? null : { label: tube ? "Intubation" : lma ? "LMA in" : "Airway in", entry: tube ? "intubation" : lma ? "lma_in" : null };
  let outButton: AirwayButton | null = null;
  if (!hideAirway || wentIn) {
    const outEntry = wentIn ? (wentIn === "intubation" ? "extubation" : "lma_out") : tube ? "extubation" : lma ? "lma_out" : null;
    outButton = { label: outEntry === "extubation" ? "Extubation" : outEntry === "lma_out" ? "LMA out" : "Airway out", entry: outEntry };
  }
  return { in: inButton, out: outButton };
}

/** What the form of an airway button offers: [entry, label]. */
export const airwayChoices = (dir: "in" | "out"): [string, string][] => (dir === "in" ? [["intubation", "Intubation"], ["lma_in", "LMA in"]] : [["extubation", "Extubation"], ["lma_out", "LMA out"]]);

export type Body = Record<string, unknown>;

/** A stop stores neither a dose nor a unit: `dose` is given for a bolus, a start and a rate change only. */
export const drugEntry = (item: { name: string; unit: string; entry?: string; route?: string }, mode: string, dose?: number): Body => ({ group: "drug", entry: item.entry ?? drugClass(item.name), name: nameWords(item.name), ...(item.route ? { route: item.route } : {}), ...(dose !== undefined ? { dose, unit: item.unit } : {}), mode });
/** The entries one tap on a tray chip writes: the drug, and the second drug given with it. */
export const trayBodies = (item: TrayItem, dose = item.dose): Body[] => [drugEntry(item, "bolus", dose), ...(item.also ? [drugEntry(item.also, "bolus", item.also.dose)] : [])];
export const eventBody = (entry: string, group: string = "event", extra: Body = {}): Body => ({ group, entry, ...extra });
export const fluidBody = (f: { entry: string; name: string; volume_ml: number; status: "started" | "completed" }): Body => ({ group: "fluid", entry: f.entry, name: nameWords(f.name), volume_ml: f.volume_ml, status: f.status });
export const bloodBody = (entry: string, units: number): Body => ({ group: "blood", entry, units });
export const lossBody = (entry: "urine_output" | "estimated_blood_loss", volume_ml: number): Body => ({ group: "loss", entry, volume_ml });
export const noteBody = (text: string): Body => ({ group: "note", entry: "note", text });
export const problemBody = (pick: string, text = ""): Body => ({ group: "event", entry: "problem", name: pick, ...(text.trim() ? { text: text.trim() } : {}) });
export const heightBody = (left: string, right: string, method: string): Body => ({ group: "event", entry: "block_height", left, right, method });
export const bromageBody = (score: number): Body => ({ group: "event", entry: "bromage", score });
export const checkBody = (c: { limb: string; onset: boolean; sensory: boolean; motor: boolean }): Body => ({ group: "event", entry: "block_check", limb: c.limb, onset: c.onset, sensory: c.sensory, motor: c.motor });
export const sedationBody = (score: number): Body => ({ group: "event", entry: "sedation_score", score });
export const lineBody = (entry: string, site = ""): Body => eventBody(entry, "line", site.trim() ? { site: site.trim() } : {});

/** One button of the Events row (Induction, Airway in, Incision, Tourniquet, Airway out), in the page's order. `body` is what one tap writes; null for an airway
 *  button with no airway card, which asks what goes in or comes out (`choices`). The page and the knob both render the row from this, so the members, groups and labels have one copy. */
export type EventsItem = { id: "induction" | "airway-in" | "incision" | "tourniquet" | "airway-out"; label: string; active?: boolean; body: Body | null; choices?: { label: string; body: Body }[] };
export function eventsRow(record: AnaesRecord, tech?: Parameters<typeof airwayButtons>[1]): EventsItem[] {
  const airway = airwayButtons(record, tech);
  const up = tourniquetIsUp(record);
  const airwayItem = (dir: "in" | "out", button: AirwayButton): EventsItem => ({
    id: dir === "in" ? "airway-in" : "airway-out", label: button.label,
    body: button.entry ? eventBody(button.entry, "airway") : null,
    ...(button.entry ? {} : { choices: airwayChoices(dir).map(([entry, label]) => ({ label, body: eventBody(entry, "airway") })) }),
  });
  return [
    { id: "induction", label: "Induction", body: eventBody("induction") },
    ...(airway.in ? [airwayItem("in", airway.in)] : []),
    { id: "incision", label: "Incision", body: eventBody("incision", "surgical") },
    { id: "tourniquet", label: up ? "Tourniquet down" : "Tourniquet up", active: up, body: eventBody(up ? "tourniquet_down" : "tourniquet_up", "surgical") },
    ...(airway.out ? [airwayItem("out", airway.out)] : []),
  ];
}
