// The technique of a case and what the Handover page shows for it. Pure code: the page, the close-out and the checks read it. No model call, no network.
// One reader, `techniqueOf`, gives the technique and where it came from; first found wins: the Set-up Technique card, the pack's technique items,
// the booking's anaesthesia type, and last an inference (the anaesthesia machine in Standby for the whole case: "not general", never a named technique).

import type { CasePack } from "@/lib/case-types";
import { hasVentilator, modeRuns } from "@/lib/vent";
import { entryKey, type Intervention } from "@/lib/handover/interventions";
import type { AnaesRecord, RecEntry } from "./model";

export type TechMode = "general" | "neuraxial" | "block" | "sedation" | "local";
export type TechSource = "setup" | "pack" | "booking" | "inferred";

/** The mode of each technique of the Set-up card. */
export const MODE_OF: Record<string, TechMode> = { general: "general", spinal: "neuraxial", epidural: "neuraxial", "nerve block": "block", sedation: "sedation", "local infiltration": "local" };
/** The booking's anaesthesia type (surgery_cases ot__anaesthesia_type) as Set-up techniques. */
export const BOOKING_TYPES: Record<string, string[]> = { GA: ["general"], SA: ["spinal"], CSEA: ["spinal", "epidural"], CAEA: ["epidural"], BLOCK: ["nerve block"], LA: ["local infiltration"] };
/** The technique items of a pack (the record vocabulary) as Set-up techniques. */
const PACK_ITEMS: Record<string, string[]> = { general: ["general"], spinal: ["spinal"], epidural: ["epidural"], "regional block": ["nerve block"], sedation: ["sedation"], combined: ["spinal", "epidural"] };

export type TechniqueView = {
  /** Where the technique came from; null when nothing names it and the machine did not stand by. */
  source: TechSource | null;
  /** The techniques, in the words of the Set-up card ("spinal", "epidural", "nerve block", ...). Empty when inferred or unknown. */
  names: string[];
  general: boolean;
  neuraxial: boolean;
  block: boolean;
  sedation: boolean;
  /** Only a local infiltration: no airway card, the local tray. */
  localOnly: boolean;
  /** Inferred only: the machine stood by the whole case, so the case is not general, and nothing says what it was. */
  unnamed: boolean;
  /** The machine stood by in every frame of the case. */
  standbyWhole: boolean;
  /** The page draws "Breathing and oxygen" in place of the airway and ventilator panel: not general, and no machine ventilated the patient. */
  breathing: boolean;
  /** The ventilator lane is not drawn: not general, and the machine stood by the whole case. */
  noVentLane: boolean;
  /** "Spinal", "Combined spinal and epidural", "Nerve block"; "No ventilation recorded" when inferred; "" when unknown. */
  label: string;
};

/** True when the machine was in Standby in every frame the pack holds. */
export const standbyWhole = (physio: CasePack["physio"]): boolean => { if (!hasVentilator(physio)) return false; const runs = modeRuns(physio); return runs.length > 0 && runs.every((run) => run.mode === "Standby"); };

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export function labelOf(names: string[]): string {
  if (names.includes("spinal") && names.includes("epidural")) return ["Combined spinal and epidural", ...names.filter((name) => name !== "spinal" && name !== "epidural").map(cap)].join(" and ");
  return names.map((name, i) => (i === 0 ? cap(name) : name)).join(" and ");
}

/** Only local infiltration among the techniques of a record (what the sign rule reads: it holds no pack). */
export const localOnlyNames = (names: string[]): boolean => names.length > 0 && names.every((name) => name === "local infiltration");

export function techniqueOf(pack: Pick<CasePack, "interventions" | "meta" | "physio">, record: Pick<AnaesRecord, "setup"> | null): TechniqueView {
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
  const setupNames = list(record?.setup.technique?.data.techniques).filter((name) => name in MODE_OF);
  const packNames = [...new Set((pack.interventions ?? []).filter((item) => item.group === "technique").flatMap((item) => PACK_ITEMS[entryKey(item.entry)] ?? []))];
  const booked = pack.meta?.record?.anaesthesia_type;
  const bookingNames = typeof booked === "string" ? BOOKING_TYPES[booked.trim().toUpperCase()] ?? [] : [];
  const standby = standbyWhole(pack.physio);
  const named: { source: TechSource; names: string[] } | null = setupNames.length ? { source: "setup", names: setupNames } : packNames.length ? { source: "pack", names: packNames } : bookingNames.length ? { source: "booking", names: bookingNames } : null;
  const names = named?.names ?? [];
  const modes = new Set(names.map((name) => MODE_OF[name]));
  const unnamed = !named && standby;
  const general = modes.has("general");
  const notGeneral = !general && (names.length > 0 || unnamed);
  const localOnly = localOnlyNames(names);
  return {
    source: named?.source ?? (unnamed ? "inferred" : null), names,
    general, neuraxial: modes.has("neuraxial"), block: modes.has("block"), sedation: modes.has("sedation"), localOnly, unnamed, standbyWhole: standby,
    breathing: notGeneral && !localOnly && (standby || !hasVentilator(pack.physio)),
    noVentLane: notGeneral && standby,
    label: unnamed ? "No ventilation recorded" : labelOf(names),
  };
}

export const SOURCE_WORDS: Record<TechSource, string> = { setup: "Set-up", pack: "Case plan", booking: "Booking", inferred: "Machine in Standby" };

// ---- the new entries --------------------------------------------------------------------------------------------------

/** The entries this module adds to the group `event`: a block height and a Bromage score. */
export const BLOCK_ENTRIES = ["block_height", "bromage"] as const;
export const isBlockEntry = (entry: string) => (BLOCK_ENTRIES as readonly string[]).includes(entry);

/** Dermatomes of a block height, T2 to L1. */
export const DERMATOMES = ["T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10", "T11", "T12", "L1"] as const;
export const HEIGHT_METHODS = ["cold", "pinprick"] as const;
export const BROMAGE_WORDS = ["Full movement of legs and feet", "Just able to flex knees, feet move freely", "Unable to flex knees, feet move", "Unable to move legs or feet"] as const;

export const isDermatome = (value: unknown): value is (typeof DERMATOMES)[number] => typeof value === "string" && (DERMATOMES as readonly string[]).includes(value);

/** The words of a block entry, kept in the item's `text`: "left T8, right T8, cold". */
export function blockWords(entry: Pick<RecEntry, "entry" | "left" | "right" | "method" | "score">): string {
  switch (entry.entry) {
    case "block_height": return entry.left && entry.right ? (entry.left === entry.right ? `${entry.left} both sides` : `left ${entry.left}, right ${entry.right}`) + (entry.method ? `, ${entry.method}` : "") : "";
    case "bromage": return entry.score !== undefined ? String(entry.score) : "";
    default: return "";
  }
}

// ---- the block panel -------------------------------------------------------------------------------------------------

export type BlockRow = { id: string; label: string; value: string };
export type BlockView = {
  rows: BlockRow[];
  /** The sentence of the summary: "Spinal at 17:05, block to T8, Bromage 3 at handover". Null when the case has no technique to name. */
  sentence: string | null;
};

const text = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const words = (value: string) => value.replace(/_/g, " ");

/** The entries that stand (not cancelled, not a cancelling entry); the same rule as `activeEntries` of the model, kept here so the two modules do not import each other. */
const standing = (record: Pick<AnaesRecord, "entries">): RecEntry[] => { const cancelled = new Set(record.entries.flatMap((item) => (item.voids ? [item.voids] : []))); return record.entries.filter((item) => !item.voids && !cancelled.has(item.id)); };

/** The last of the record's standing entries of one kind up to the cursor (case ms). */
export function lastEntry(record: Pick<AnaesRecord, "entries"> | null, t0: string, cursor: number, entry: string): RecEntry | undefined {
  if (!record) return undefined;
  const start = Date.parse(t0);
  return standing(record).filter((item) => item.entry === entry && Date.parse(item.t) - start <= cursor).sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];
}

/** The level of a height: "T8" when both sides are the same, "left T8, right T10" when they differ. */
export const heightLevel = (entry: { left?: string; right?: string }) => (entry.left && entry.left === entry.right ? entry.left : `left ${entry.left ?? "?"}, right ${entry.right ?? "?"}`);

/** An injection of local anaesthetic into the neuraxis or round a nerve: the first one of the interventions up to the cursor. */
function injectionOf(items: Intervention[], cursor: number, route: (name: string) => string | undefined): Intervention | undefined {
  return items.filter((item) => item.group === "drug" && entryKey(item.entry) === "local anaesthetic" && item.name && item.t_rel_ms <= cursor && ["intrathecal", "epidural", "perineural"].includes(route(item.name) ?? ""))
    .sort((a, b) => a.t_rel_ms - b.t_rel_ms)[0];
}

type BlockContext = {
  tech: TechniqueView;
  record: AnaesRecord | null;
  items: Intervention[];
  t0: string;
  /** Case ms. */
  cursor: number;
  /** The cursor is at or after the end of the case: the handover values of the close-out count. */
  ended: boolean;
  clock: (ms: number) => string;
  /** The route of a drug of the vocabulary, and its words ("bupivacaine heavy"). */
  route: (name: string) => string | undefined;
  nameWords: (name: string) => string;
  unitLabel: (unit: string) => string;
};

/** What the Block panel and the summary sentence read, at the cursor. Empty rows for a case with neither a neuraxial block nor a nerve block. */
export function blockView(ctx: BlockContext): BlockView {
  const { tech, record } = ctx;
  const rows: BlockRow[] = [];
  const card = (key: string) => text(record?.setup.technique?.data[key]);
  const at = (entry: RecEntry) => ctx.clock(Date.parse(entry.t) - Date.parse(ctx.t0));
  const injection = injectionOf(ctx.items, ctx.cursor, ctx.route);
  const injected = (fallback: string) => {
    const dose = injection ? `${ctx.nameWords(injection.name ?? "")}${injection.dose !== undefined ? ` ${injection.dose} ${ctx.unitLabel(injection.unit ?? "mg")}` : ""}` : fallback;
    return injection ? `${ctx.clock(injection.t_rel_ms)}${dose ? `, ${dose}` : ""}` : dose ? `Time not logged, ${dose}` : "Not logged yet";
  };
  const closeBlock = ctx.ended ? record?.closeout.block : undefined;
  const height = lastEntry(record, ctx.t0, ctx.cursor, "block_height");
  const bromage = lastEntry(record, ctx.t0, ctx.cursor, "bromage");
  const heightShown = closeBlock?.left && closeBlock.right ? { left: closeBlock.left, right: closeBlock.right } : height;
  const bromageShown = closeBlock?.bromage !== undefined ? closeBlock.bromage : bromage?.score;

  if (tech.neuraxial) {
    const spinal = tech.names.includes("spinal");
    const epidural = tech.names.includes("epidural");
    rows.push({ id: "technique", label: "Technique", value: `${labelOf(tech.names.filter((name) => name === "spinal" || name === "epidural"))}${tech.source ? ` (${SOURCE_WORDS[tech.source]})` : ""}` });
    const level = [spinal && card("spinal.level") ? `spinal ${card("spinal.level")}` : "", epidural && card("epidural.level") ? `epidural ${card("epidural.level")}` : ""].filter(Boolean).join(", ");
    if (level) rows.push({ id: "level", label: "Level", value: level });
    const drug = [spinal ? [card("spinal.drug"), card("spinal.conc") ? `${card("spinal.conc")} %` : "", card("spinal.volume") ? `${card("spinal.volume")} mL` : ""].filter(Boolean).join(" ") : "", epidural ? card("epidural.drug") : ""].filter(Boolean).map(words).join("; ");
    rows.push({ id: "injected", label: "Injected", value: injected(drug) });
    rows.push({ id: "height", label: "Block height", value: height ? `${heightLevel(height)}, ${height.method} at ${at(height)}` : "Not checked yet" });
    rows.push({ id: "bromage", label: "Bromage", value: bromage?.score !== undefined ? `${bromage.score} at ${at(bromage)}` : "Not scored yet" });
  }
  if (closeBlock && (closeBlock.left || closeBlock.bromage !== undefined || closeBlock.urine || closeBlock.sensory_t)) {
    const bits = [closeBlock.left && closeBlock.right ? `block to ${heightLevel(closeBlock)}` : "", closeBlock.bromage !== undefined ? `Bromage ${closeBlock.bromage}` : "", closeBlock.sensory_t ? `last sensory check ${ctx.clock(Date.parse(closeBlock.sensory_t) - Date.parse(ctx.t0))}` : "", closeBlock.urine ? `urine ${closeBlock.urine}` : ""].filter(Boolean);
    rows.push({ id: "handover", label: "At handover", value: bits.join(", ") });
  }

  // The sentence of the summary.
  let sentence: string | null = null;
  if (tech.unnamed) sentence = "No ventilation recorded";
  else if (tech.neuraxial) {
    const parts: string[] = [];
    const when = injection ? ` at ${ctx.clock(injection.t_rel_ms)}` : "";
    if (tech.neuraxial) {
      parts.push(`${labelOf(tech.names.filter((name) => name === "spinal" || name === "epidural"))}${when}`);
      parts.push(heightShown ? `block to ${heightLevel(heightShown)}` : "block height not checked yet");
      if (bromageShown !== undefined) parts.push(`Bromage ${bromageShown}${ctx.ended && closeBlock?.bromage !== undefined ? " at handover" : ""}`);
    }
    sentence = parts.join(", ");
  }
  return { rows, sentence };
}
