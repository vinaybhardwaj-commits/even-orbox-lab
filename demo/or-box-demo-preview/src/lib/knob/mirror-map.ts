// The mirror's one mapping table: where the knob is (a section, a node id of the knob menu) -> what the During tab outlines. Display only; nothing here stores anything.
// A node maps to exactly one of: a chip (a button of the During tab), a row, or "ghost only" (no chip on screen: only the ghost line shows).
// Chips are found on screen by `data-rec-chip` (a drug of the tray) or `data-rec-btn` (any other button); rows by `data-rec-row`.

import type { Node, Menu } from "./types";

/** The nine Home sections of the knob menu, in ring order (menu.ts). */
export const SECTION_IDS = ["drugs", "case", "blood", "problem", "position", "fluids", "urine", "bloodloss", "events"] as const;
export type SectionId = (typeof SECTION_IDS)[number];
export const isSectionId = (value: unknown): value is SectionId => typeof value === "string" && (SECTION_IDS as readonly string[]).includes(value);

/** One unique key per tray item, in tray order: the first item of a name keeps its name (so existing ids stay stable); a later item of the same name gets `<name>:<unit>`, and `:<n>` when that is taken too.
 *  The knob menu ids (`drug:<key>`) and the During tab chips (`data-rec-chip`) both use it, so an id maps to exactly one node and one chip. */
export function trayKeys(items: ReadonlyArray<{ name: string; unit: string }>): string[] {
  const used = new Set<string>();
  return items.map((item) => {
    let key = item.name;
    if (used.has(key)) { key = `${item.name}:${item.unit}`; for (let n = 2; used.has(key); n++) key = `${item.name}:${item.unit}:${n}`; }
    used.add(key);
    return key;
  });
}

/** The During tab rows (the `label` of each Row). */
export type RowName = "Time" | "Events" | "Position" | "Drugs" | "Infusions" | "Gases" | "In and out";

export type Target =
  | { kind: "chip"; /** A drug of the tray or of the infusions (`data-rec-chip`). */ drug: string }
  | { kind: "chip"; /** Any other button (`data-rec-btn`). */ btn: string }
  | { kind: "row"; rows: RowName[] }
  | { kind: "ghost" };

const chipBtn = (btn: string): Target => ({ kind: "chip", btn });
const chipDrug = (drug: string): Target => ({ kind: "chip", drug });
const GHOST: Target = { kind: "ghost" };

/** What a Home section outlines: its rows, or (Problem) the Problem chip; the Case section outlines nothing (an empty list of rows). */
export function sectionTarget(section: string): Target {
  switch (section) {
    case "drugs": return { kind: "row", rows: ["Drugs", "Infusions", "Gases"] };
    case "events": return { kind: "row", rows: ["Events"] };
    case "position": return { kind: "row", rows: ["Position"] };
    case "fluids": case "blood": case "urine": case "bloodloss": return { kind: "row", rows: ["In and out"] };
    case "problem": return chipBtn("ev-problem");
    default: return { kind: "row", rows: [] };
  }
}

/** What a node of the knob menu outlines. `parent`: the list the node is in (the children of an event list or of an infusion list belong to its chip). Sections: use sectionTarget. */
export function nodeTarget(node: Node, parent?: Node | null): Target {
  const idOf = (n: Node | null | undefined): string => (n && "id" in n && typeof n.id === "string" ? n.id : "");
  const id = idOf(node);
  if (node.kind === "case" || node.kind === "last" || !id) return GHOST;
  const [head = "", a = "", b = ""] = id.split(":");
  switch (head) {
    case "drug": {
      // The id is `drug:<key>` (a drug or an infusion list) or `drug:<key>:stop|start:..|rate:..` (a choice of the infusion list, which belongs to the list's chip).
      const parentId = idOf(parent);
      if (node.kind === "entry" && parentId.startsWith("drug:")) return chipDrug(parentId.slice("drug:".length));
      return a ? chipDrug(id.slice("drug:".length)) : GHOST;
    }
    case "blood": return chipBtn("io-blood");
    case "problem": return chipBtn("ev-problem");
    case "position": return a ? chipBtn(`pos-${a}`) : GHOST;
    case "fluid": return /^\d+$/.test(a) ? chipBtn(`io-quick-${a}`) : GHOST;
    case "loss": return a === "urine_output" ? chipBtn("io-urine") : a === "estimated_blood_loss" ? chipBtn("io-loss") : GHOST;
    case "more": return chipBtn("ev-more");
    case "event": {
      // The choices of the airway lists ("event:intubation") belong to the list's chip ("ev-airway-in").
      if (idOf(parent).startsWith("event:")) return chipBtn(`ev-${idOf(parent).slice("event:".length)}`);
      return a && !b ? chipBtn(`ev-${a}`) : GHOST;
    }
    default: return GHOST;
  }
}

/** The target of the knob's place: the item under the cursor, else the last list of the path, else the section. `nodes`: node id -> { node, parent } of the case's menu. */
export function indexMenu(menu: Menu): Map<string, { node: Node; parent: Node | null; section: string }> {
  const out = new Map<string, { node: Node; parent: Node | null; section: string }>();
  const walk = (nodes: Node[], parent: Node | null, section: string) => {
    for (const node of nodes) {
      const id = "id" in node ? node.id : undefined;
      if (id) out.set(id, { node, parent, section });
      if (node.kind === "list" || node.kind === "section") walk(node.children, node, section);
    }
  };
  for (const s of menu.home) { out.set(s.id, { node: s, parent: null, section: s.id }); walk(s.children, s, s.id); }
  return out;
}

export type Place = { section: string | null; path: string[]; item: string | null };
/** The target of a cursor's place: the chip (or ghost-only) of the item under the cursor; with no item, the section's own target. */
export function placeTarget(place: Place, index: Map<string, { node: Node; parent: Node | null }>): Target {
  if (place.item) {
    const held = index.get(place.item);
    if (held) return held.node.kind === "section" ? sectionTarget(place.item) : nodeTarget(held.node, held.parent);
  }
  return place.section ? sectionTarget(place.section) : { kind: "row", rows: [] };
}

/** The During tab row that holds a target's chip, for the ghost line: the drug's row from the tray and infusions on screen, else the fixed row of the button. */
export function rowOfTarget(target: Target, names: { tray: string[]; infusions: string[]; gases: string[] }): RowName | null {
  if (target.kind === "row") return target.rows[0] ?? null;
  if (target.kind === "ghost") return null;
  if ("drug" in target) return names.tray.includes(target.drug) ? "Drugs" : names.infusions.includes(target.drug) ? "Infusions" : names.gases.includes(target.drug) ? "Gases" : null;
  const btn = target.btn;
  if (btn.startsWith("pos-")) return "Position";
  if (btn.startsWith("io-")) return "In and out";
  if (btn.startsWith("ev-")) return "Events";
  return null;
}
