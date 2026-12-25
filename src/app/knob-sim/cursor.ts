// The cursor message the knob sends (K1), made from the navigation state: { screen, section, path, item, value, unit, offsetMin }, ids of the knob menu.
// The simulator posts it to POST /api/anaes-record/knob-cursor exactly as the gateway will (K2); the Handover mirrors it. Display only.

import type { Mode, State } from "@/lib/knob/nav";
import type { Node } from "@/lib/knob/types";

export type CursorBody = {
  screen: "home" | "list" | "confirm" | "offset" | "saved" | "no_case";
  section: string | null; path: string[]; item: string | null; value: number | null; unit: string | null; offsetMin: number;
};

function listAt(state: State, path: string[]): Node[] {
  let nodes: Node[] = state.menu.home;
  for (const id of path) {
    const next = nodes.find((n) => (n.kind === "list" || n.kind === "section") && n.id === id);
    if (!next || (next.kind !== "list" && next.kind !== "section")) return [];
    nodes = next.children;
  }
  return nodes;
}
const idOf = (node: Node | undefined): string | null => (node && "id" in node ? node.id : null);

export function cursorOf(state: State): CursorBody {
  const home = state.menu.home;
  const homeSection = home[state.sec]?.id ?? home[0]?.id ?? null;
  const base = { path: [] as string[], item: null as string | null, value: null as number | null, unit: null as string | null, offsetMin: 0 };
  if (state.noCase) return { ...base, screen: "no_case", section: null };
  const of = (m: Mode): CursorBody => {
    switch (m.kind) {
      case "home": return { ...base, screen: "home", section: home[m.i]?.id ?? homeSection };
      case "list": return { ...base, screen: "list", section: m.path[0] ?? homeSection, path: m.path, item: m.i > 0 ? idOf(listAt(state, m.path)[m.i - 1]) : null };
      case "confirm": {
        const adjust = m.node.kind === "adjust" && !m.gone ? m.node : null; // an item that has left the menu shows no amount (as the firmware's cursor.h)
        return { ...base, screen: "confirm", section: m.path[0] ?? homeSection, path: m.path, item: m.id, value: adjust ? adjust.options[m.option] ?? null : null, unit: adjust?.unit_label ?? null, offsetMin: m.offsetMin };
      }
      case "offset": {
        const from = of(m.back);
        const item = m.src?.id ?? from.item;
        const path = m.src?.path ?? from.path;
        return { ...from, screen: "offset", path, item, offsetMin: state.menu.offsets[m.i] ?? 0, section: path[0] ?? from.section };
      }
      case "result": return m.result === "refused" ? { ...base, screen: "home", section: homeSection } : { ...base, screen: "saved", section: homeSection };
      // Last entries, the cancel screen and a held entry are, for the mirror, the Case section's list (as the firmware's cursor.h sends them).
      case "last": case "cancel": case "held": {
        const section = home.find((s) => s.children.some((n) => n.kind === "last"))?.id ?? null;
        return { ...base, screen: "list", section, path: section ? [section] : [] };
      }
      default: return { ...base, screen: "home", section: homeSection };
    }
  };
  return of(state.mode);
}
