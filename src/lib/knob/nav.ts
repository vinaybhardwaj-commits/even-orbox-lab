// The navigation of the OR Box Knob, as pure code with no I/O. The firmware follows this file rule for rule; golden.json (written by nav.test.mjs) holds the sequences it is checked against.
// initial(menu) -> State; step(state, input, now_ms) -> { state, effect? }; screen(state) -> what the round screen draws.

import type { AdjustNode, CaseItem, EntryNode, KnobBody, ListNode, Menu, Node } from "./types";

export const RESULT_MS = 10000;
export const HOLD_MS = 1000;

export type Input =
  | { type: "turn"; dir: 1 | -1 }
  | { type: "press" }
  /** The press was held for HOLD_MS or more. */
  | { type: "hold" }
  /** A touch on an item: select it and press. `index` is the item's `index` in screen(). */
  | { type: "tap"; index: number }
  | { type: "tick" }
  // Host events (not the person's hands): the transport's answer for an entry, a new menu, a new list of cases.
  | { type: "ack"; seq: number; ok: boolean; ids?: string[]; error?: string }
  | { type: "menu"; menu: Menu }
  | { type: "cases"; cases: CaseItem[] };

export type StoreEffect = { caseId: string; body: KnobBody; t_offset_min: number; seq: number; line: string };
export type Effect = { store: StoreEffect } | { undo: number } | { switch_case: string };

export type Done = { seq: number; line: string; clock: string; status: "queued" | "saved" | "refused"; ids?: string[]; error?: string; undone: boolean };
export type Pending = { label: string; line: string; body: KnobBody };

export type Mode =
  | { kind: "home"; i: number }
  /** `path` is the ids of the lists opened from Home; index 0 of a list is "‹ Back". */
  | { kind: "list"; path: string[]; i: number }
  | { kind: "confirm"; path: string[]; id: string; option: number; offsetMin: number }
  | { kind: "offset"; pending: Pending; i: number; back: Mode }
  | { kind: "result"; result: "saved" | "queued" | "refused"; line: string; clock: string; ids?: string[]; entrySeq: number; until_ms: number }
  | { kind: "last"; i: number }
  | { kind: "cancel"; seq: number }
  | { kind: "case"; i: number; confirm: number | null }
  /** A new case was asked for; nothing is stored until its menu arrives. */
  | { kind: "loading"; caseId: string };

export type State = { menu: Menu; cases: CaseItem[]; tzMin: number; seq: number; done: Done[]; mode: Mode };

export const initial = (menu: Menu, opts: { cases?: CaseItem[]; tzMin?: number; seq?: number } = {}): State =>
  ({ menu, cases: opts.cases ?? [], tzMin: opts.tzMin ?? 330, seq: opts.seq ?? 0, done: [], mode: { kind: "home", i: 0 } });

// ---- the items of a screen ----------------------------------------------------------------------------------------------------

type Item = { text: string; node?: Node; back?: true };
const BACK: Item = { text: "‹ Back", back: true };

function listAt(menu: Menu, path: string[]): Node[] {
  let nodes: Node[] = menu.home;
  for (const id of path) {
    const next = nodes.find((n): n is ListNode => n.kind === "list" && n.id === id);
    if (!next) return [];
    nodes = next.children;
  }
  return nodes;
}
const nodeText = (node: Node): string => (node.kind === "last" ? "Last entries" : node.kind === "case" ? "Case" : node.kind === "list" ? `${node.label} ›` : node.label);
const asItems = (nodes: Node[]): Item[] => nodes.map((node) => ({ text: nodeText(node), node }));
const nodeOf = (menu: Menu, path: string[], id: string): AdjustNode | undefined => listAt(menu, path).find((n): n is AdjustNode => n.kind === "adjust" && n.id === id);

const standing = (state: State) => state.done.filter((d) => !d.undone && d.status !== "refused").slice(0, 5);
const wrap = (i: number, n: number) => (n <= 0 ? 0 : ((i % n) + n) % n);
const pad = (n: number) => String(n).padStart(2, "0");
export function clockOf(ms: number, tzMin: number): string {
  const d = new Date(ms + tzMin * 60000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
const fill = (template: string, value: number) => template.replace("{v}", String(value));
const bodyWith = (node: AdjustNode, value: number): KnobBody => {
  const set = (entry: Record<string, unknown>) => ({ ...entry, [node.field]: value });
  return "entries" in node.body ? { entries: node.body.entries.map((entry, i) => (i === 0 ? set(entry) : entry)) } : { entry: set(node.body.entry) };
};

/** The items of the screen the state shows (Home and lists), or null for the other screens. */
function itemsOf(state: State): Item[] | null {
  const m = state.mode;
  if (m.kind === "home") return asItems(state.menu.home);
  if (m.kind === "list") return [BACK, ...asItems(listAt(state.menu, m.path))];
  if (m.kind === "offset") return state.menu.offsets.map((n) => ({ text: n === 0 ? "Now" : `${n} min ago` }));
  if (m.kind === "last") return standing(state).map((d) => ({ text: `${d.clock} ${d.line}` }));
  if (m.kind === "case") return state.cases.map((c, j) => ({ text: m.confirm === j ? `Switch to ${c.label}?` : c.label }));
  return null;
}

// ---- the step ---------------------------------------------------------------------------------------------------------------------

type Out = { state: State; effect?: Effect };
const to = (state: State, mode: Mode, effect?: Effect): Out => ({ state: { ...state, mode }, ...(effect ? { effect } : {}) });
const home = (state: State, i = 0): Out => to(state, { kind: "home", i });

function store(state: State, pending: Pending, offsetMin: number, now: number): Out {
  const seq = state.seq + 1;
  const clock = clockOf(now - offsetMin * 60000, state.tzMin);
  const done: Done = { seq, line: pending.line, clock, status: "queued", undone: false };
  const next: State = { ...state, seq, done: [done, ...state.done] };
  return to(next, { kind: "result", result: "queued", line: pending.line, clock, entrySeq: seq, until_ms: now + RESULT_MS },
    { store: { caseId: state.menu.caseId, body: pending.body, t_offset_min: offsetMin, seq, line: pending.line } });
}

function pressItem(state: State, item: Item, path: string[] | null, now: number): Out {
  if (item.back) {
    if (!path || !path.length) return home(state);
    const parent = path.slice(0, -1);
    const at = listAt(state.menu, parent).findIndex((n) => n.kind === "list" && n.id === path[path.length - 1]);
    return parent.length ? to(state, { kind: "list", path: parent, i: at + 1 }) : home(state, Math.max(at, 0));
  }
  const node = item.node;
  if (!node) return out(state);
  if (node.kind === "list") return to(state, { kind: "list", path: [...(path ?? []), node.id], i: node.children.length ? 1 : 0 });
  if (node.kind === "entry") return store(state, { label: node.label, line: node.line, body: node.body }, 0, now);
  if (node.kind === "adjust") return to(state, { kind: "confirm", path: path ?? [], id: node.id, option: node.index, offsetMin: 0 });
  if (node.kind === "last") return to(state, { kind: "last", i: 0 });
  return to(state, { kind: "case", i: 0, confirm: null });
}
const out = (state: State): Out => ({ state });

function ack(state: State, input: Extract<Input, { type: "ack" }>): Out {
  const status = input.ok ? "saved" : "refused";
  const done = state.done.map((d) => (d.seq === input.seq ? { ...d, status: status as Done["status"], ids: input.ids ?? d.ids, error: input.error } : d));
  const m = state.mode;
  const mode: Mode = m.kind === "result" && m.entrySeq === input.seq ? { ...m, result: status, ids: input.ids ?? m.ids, line: input.ok ? m.line : input.error ?? m.line } : m;
  return to({ ...state, done }, mode);
}

export function step(state: State, input: Input, now_ms: number): Out {
  if (input.type === "ack") return ack(state, input);
  if (input.type === "cases") return out({ ...state, cases: input.cases });
  if (input.type === "menu") return home({ ...state, menu: input.menu });
  const m = state.mode;
  if (m.kind === "loading") return out(state);
  if (input.type === "tick") return m.kind === "result" && now_ms >= m.until_ms ? home(state) : out(state);

  // The result screen: hold undoes, any turn or press leaves.
  if (m.kind === "result") {
    if (input.type === "hold") {
      const done = state.done.map((d) => (d.seq === m.entrySeq ? { ...d, undone: true } : d));
      return m.result === "refused" ? home(state) : to({ ...state, done }, { kind: "home", i: 0 }, { undo: m.entrySeq });
    }
    return input.type === "turn" || input.type === "press" || input.type === "tap" ? home(state) : out(state);
  }

  if (m.kind === "confirm") {
    const node = nodeOf(state.menu, m.path, m.id);
    if (!node) return home(state);
    const pending = (): Pending => ({ label: node.label, line: fill(node.line_template, node.options[m.option]), body: bodyWith(node, node.options[m.option]) });
    if (input.type === "turn") return to(state, { ...m, option: Math.min(node.options.length - 1, Math.max(0, m.option + input.dir)) });
    if (input.type === "press" || input.type === "tap") return store(state, pending(), m.offsetMin, now_ms);
    if (input.type === "hold") return to(state, { kind: "offset", pending: pending(), i: 0, back: m });
    return out(state);
  }

  if (m.kind === "cancel") {
    if (input.type === "press" || input.type === "tap") return to({ ...state, done: state.done.map((d) => (d.seq === m.seq ? { ...d, undone: true } : d)) }, { kind: "last", i: 0 }, { undo: m.seq });
    return input.type === "turn" || input.type === "hold" ? to(state, { kind: "last", i: 0 }) : out(state);
  }

  const items = itemsOf(state) ?? [];
  const i = (m as { i: number }).i;
  const setI = (n: number): Mode => ({ ...(m as Mode & { i: number }), i: n, ...(m.kind === "case" ? { confirm: null } : {}) }) as Mode;

  if (input.type === "turn") return items.length ? to(state, setI(wrap(i + input.dir, items.length))) : out(state);

  if (input.type === "tap" || input.type === "press") {
    const pos = input.type === "tap" ? input.index : i;
    if (input.type === "tap" && (pos < 0 || pos >= items.length)) return out(state);
    const base = input.type === "tap" ? { ...state, mode: setI(pos) } : state;
    if (m.kind === "home") return pressItem(base, items[pos], null, now_ms);
    if (m.kind === "list") return pressItem(base, items[pos], m.path, now_ms);
    if (m.kind === "offset") return store(state, m.pending, state.menu.offsets[pos] ?? 0, now_ms);
    if (m.kind === "last") { const d = standing(state)[pos]; return d ? to(state, { kind: "cancel", seq: d.seq }) : out(state); }
    if (m.kind === "case") {
      const c = state.cases[pos];
      if (!c) return out(state);
      if (m.confirm !== pos) return to(state, { kind: "case", i: pos, confirm: pos });
      if (c.id === state.menu.caseId) return home(state);
      return to(state, { kind: "loading", caseId: c.id }, { switch_case: c.id });
    }
    return out(state);
  }

  if (input.type === "hold") {
    if (m.kind === "offset") return to(state, m.back);
    if (m.kind === "home" || m.kind === "list") {
      const item = items[i];
      if (item?.node?.kind === "entry") { const n = item.node as EntryNode; return to(state, { kind: "offset", pending: { label: n.label, line: n.line, body: n.body }, i: 0, back: m }); }
      return out(state);
    }
    if (m.kind === "last" || m.kind === "case") return home(state);
  }
  return out(state);
}

// ---- the screen -------------------------------------------------------------------------------------------------------------------

export type ScreenItem = { index: number; text: string; selected: boolean };
export type Screen = {
  /** The case label: on every screen. */
  header: string;
  title: string;
  /** A window of at most 5 items around the selected one. `index` is the absolute index (use it for `tap`). */
  items: ScreenItem[];
  selected: number;
  hint: string;
  /** The big line of Confirm, Result and CancelConfirm. */
  value?: string;
  ring: "green" | "amber" | "red" | null;
};

const WINDOW = 5;
export function screen(state: State): Screen {
  const m = state.mode;
  const header = state.menu.case.label;
  const windowOf = (all: Item[], sel: number): ScreenItem[] => {
    const start = Math.max(0, Math.min(all.length - WINDOW, sel - 2));
    return all.slice(start, start + WINDOW).map((item, k) => ({ index: start + k, text: item.text, selected: start + k === sel }));
  };
  switch (m.kind) {
    case "home": case "list": {
      const all = itemsOf(state) ?? [];
      const node = all[m.i]?.node;
      const hint = !node ? "press: back" : node.kind === "entry" ? "press: store · hold: time" : node.kind === "adjust" ? "press: set amount" : node.kind === "list" ? "press: open" : "press: open";
      const title = m.kind === "home" ? "Menu" : (listAt(state.menu, m.path.slice(0, -1)).find((n) => n.kind === "list" && n.id === m.path[m.path.length - 1]) as ListNode | undefined)?.label ?? "Menu";
      return { header, title, items: windowOf(all, m.i), selected: m.i, hint, ring: null };
    }
    case "confirm": {
      const node = nodeOf(state.menu, m.path, m.id);
      const value = node ? fill(node.line_template, node.options[m.option]) : "";
      return { header, title: "Confirm", items: [], selected: 0, hint: "turn: amount · press: store · hold: time", value, ring: null };
    }
    case "offset": return { header, title: "When?", items: windowOf(itemsOf(state) ?? [], m.i), selected: m.i, hint: "turn · press: store", value: m.pending.line, ring: null };
    case "result": return { header, title: m.result === "saved" ? "Saved" : m.result === "queued" ? "Queued" : "Not saved", items: [], selected: 0, hint: m.result === "refused" ? "press: leave" : "hold: undo", value: m.result === "refused" ? m.line : `${m.line} at ${m.clock}`, ring: m.result === "saved" ? "green" : m.result === "queued" ? "amber" : "red" };
    case "last": { const all = itemsOf(state) ?? []; return { header, title: "Last entries", items: all.length ? windowOf(all, m.i) : [{ index: 0, text: "None yet", selected: true }], selected: m.i, hint: "press: undo · hold: leave", ring: null }; }
    case "cancel": { const d = state.done.find((x) => x.seq === m.seq); return { header, title: "Undo this?", items: [], selected: 0, hint: "press: undo · turn: keep", value: d ? `${d.clock} ${d.line}` : "", ring: null }; }
    case "case": return { header, title: "Case", items: windowOf(itemsOf(state) ?? [], m.i), selected: m.i, hint: m.confirm === null ? "press: choose" : "press again: switch", ring: null };
    case "loading": return { header, title: "Switching", items: [], selected: 0, hint: "wait", ring: null };
  }
}
