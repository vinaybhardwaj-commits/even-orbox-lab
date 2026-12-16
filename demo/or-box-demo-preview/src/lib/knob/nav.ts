// The navigation of the OR Box Knob, as pure code with no I/O. The firmware follows this file rule for rule; golden.json (written by nav.test.mjs) holds the sequences it is checked against.
// initial(menu) -> State; step(state, input, now_ms) -> { state, effect? }; screen(state) -> what the round screen draws.
//
// FIRMWARE RULES for the host (the gateway link) around this file:
//  1. The knob is bound to one OT and never switches case. The gateway pushes { type: "menu" } for the OT's active case (and again after a change), or { type: "no_case" }.
//     Fetch the menu again after every store ack and undo ack, and every 30 s while idle; give every request an id and drop a reply that is not the newest request's.
//     A menu for the case on screen replaces state.menu and changes nothing else: the mode, the Result and its undo window (until_ms, arm) stay, and a cursor on Home or in a
//     list stays on the same item id when that item is still there (else it is clamped, or the screen falls back to Home). An open Confirm keeps the node it was opened with;
//     if that item is no longer in the menu the Confirm says "This item changed, go back" and cannot be saved.
//     A menu for ANOTHER caseId is a case change: an open Confirm or Offset is dropped, "Case changed" shows for 3 s, then Home on the same section. Nothing confirmed for the old case
//     is stored after that. The Result of the last entry keeps its undo window; the undo goes by the entry's own seq and case.
//     { type: "no_case" }: Home says "No active case" and nothing opens into anything that can store (only the Case section, read only). Turning still works.
//     An ack with error "case_closed" means the gateway refused the entry because its case is no longer active: the knob keeps it and Last 5 shows "Not sent: case closed".
//  2. Every input but a tick on a Result that has passed its 10 s (now_ms >= until_ms) only leaves the Result: the undo window is checked at the moment of the input,
//     never only on a tick, so a coarse tick cannot undo late.
//  3. Answer an undo with { type: "undo_ack", seq, ok, error? }. A refusal (for example a signed record) puts the entry back in Last and shows a red "Not undone" Result
//     with the server's plain line; the entry stands.

import type { AdjustNode, EntryNode, KnobBody, ListNode, Menu, Node, SectionNode } from "./types";

export const RESULT_MS = 10000;
export const HOLD_MS = 1000;

export type Input =
  | { type: "turn"; dir: 1 | -1 }
  | { type: "press" }
  /** The knob's physical press was held for HOLD_MS or more. Only this input (never a touch) undoes from a Result, leaves Last or Case, or closes Offset. */
  | { type: "hold" }
  /** A still touch of HOLD_MS or more on the screen. It opens Offset on an entry or on a Confirm, exactly where a knob hold does, and does nothing else: it never undoes or cancels. */
  | { type: "touchHold" }
  /** A touch on an item. On Home and in lists it opens the item (an `entry` opens Confirm: a stray touch never stores). `index` is the item's `index` in screen(). */
  | { type: "tap"; index: number }
  /** A swipe never stores, undoes or cancels. right = back one level; left on Home = next group to the left; up = next page or option, down = previous. */
  | { type: "swipe"; dir: "left" | "right" | "up" | "down" }
  /** A tap on an explicit on-screen button of screen().buttons. These, press and hold are the only inputs that store, undo or cancel. */
  | { type: "button"; id: "save" | "back" | "cancel" | "undo" | "keep" | "step:-50" | "step:50" | "step:100" | "step:250" }
  | { type: "tick" }
  // Host events (not the person's hands): the transport's answer for an entry, a new menu, or "no active case".
  | { type: "ack"; seq: number; ok: boolean; ids?: string[]; error?: string }
  | { type: "undo_ack"; seq: number; ok: boolean; error?: string }
  | { type: "menu"; menu: Menu }
  | { type: "no_case" };

export type StoreEffect = { caseId: string; body: KnobBody; t_offset_min: number; seq: number; line: string };
export type Effect = { store: StoreEffect } | { undo: number };

export type Done = { seq: number; caseId: string; line: string; clock: string; status: "queued" | "saved" | "refused" | "closed"; ids?: string[]; error?: string; undone: boolean };
export type Pending = { label: string; line: string; body: KnobBody };

export type Mode =
  | { kind: "home"; i: number }
  /** `path` is the ids of the lists opened from Home; index 0 of a list is "‹ Back". */
  | { kind: "list"; path: string[]; i: number }
  /** `node` is the node the Confirm was opened with; a menu refresh never changes it. `gone`: the item is no longer in the menu (nothing can be saved). */
  | { kind: "confirm"; path: string[]; id: string; option: number; offsetMin: number; node: AdjustNode | EntryNode; gone?: true }
  /** `src`: set when the Offset was opened from a list row: the list path and row id, checked against the menu before anything is stored. */
  | { kind: "offset"; pending: Pending; i: number; back: Mode; src?: { path: string[]; id: string } }
  | { kind: "result"; result: "saved" | "queued" | "refused"; line: string; clock: string; ids?: string[]; entrySeq: number; until_ms: number; /** The refusal of an undo (red ring, "Not undone"). */ undo?: true; /** The Undo button was tapped once: a second tap before this time undoes. */ arm?: number | null }
  | { kind: "last"; i: number }
  | { kind: "cancel"; seq: number }
  /** "Case changed" (or no active case) for 3 s; then Home on the section used. Any input leaves it early. */
  | { kind: "notice"; text: string; until_ms: number };

/** `sec`: the Home section last entered (the cursor returns to it after a store, an undo, a Result timeout, or leaving Last or Case). */
export type State = { menu: Menu; tzMin: number; seq: number; done: Done[]; mode: Mode; sec: number; /** The gateway said there is no active case. */ noCase?: true };

export const NOTICE_MS = 3000;
export const initial = (menu: Menu, opts: { tzMin?: number; seq?: number } = {}): State =>
  ({ menu, tzMin: opts.tzMin ?? 330, seq: opts.seq ?? 0, done: [], mode: { kind: "home", i: 0 }, sec: 0 });

// ---- the items of a screen ----------------------------------------------------------------------------------------------------

type Item = { text: string; node?: Node; back?: true };
const BACK: Item = { text: "‹ Back", back: true };

/** True when every id of the path still names a list or section of the menu. */
function pathExists(menu: Menu, path: string[]): boolean {
  let nodes: Node[] = menu.home;
  for (const id of path) {
    const next = nodes.find((n): n is ListNode | SectionNode => (n.kind === "list" || n.kind === "section") && n.id === id);
    if (!next) return false;
    nodes = next.children;
  }
  return true;
}
function listAt(menu: Menu, path: string[]): Node[] {
  let nodes: Node[] = menu.home;
  for (const id of path) {
    const next = nodes.find((n): n is ListNode | SectionNode => (n.kind === "list" || n.kind === "section") && n.id === id);
    if (!next) return [];
    nodes = next.children;
  }
  return nodes;
}
/** The Case section's own id: the section that holds Last 5 entries. */
const caseSection = (menu: Menu): string | undefined => menu.home.find((n) => n.children.some((c) => c.kind === "last"))?.id;
const nodeText = (node: Node, state: State): string => (node.kind === "last" ? "Last 5 entries" : node.kind === "case" ? (state.noCase ? "No active case" : state.menu.case.label) : node.kind === "list" ? `${node.label} ›` : node.label);
const asItems = (nodes: Node[], state: State): Item[] => nodes.map((node) => ({ text: nodeText(node, state), node }));

/** Last: the entries of the case on screen that stand (not undone, not refused), and the entries the gateway refused because their case was closed (kept here, never re-sent). */
const standing = (state: State) => state.done.filter((d) => (d.status === "closed" ? !d.undone : d.caseId === state.menu.caseId && !d.undone && d.status !== "refused")).slice(0, 5);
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
  if (m.kind === "home") return asItems(state.menu.home, state);
  if (m.kind === "list") return [BACK, ...asItems(listAt(state.menu, m.path), state)];
  if (m.kind === "offset") return state.menu.offsets.map((n) => ({ text: n === 0 ? "Now" : `${n} min ago` }));
  if (m.kind === "last") return standing(state).map((d) => ({ text: d.status === "closed" ? `${d.clock} ${d.line} · Not sent: case closed` : `${d.clock} ${d.line}` }));
  return null;
}

// ---- the step ---------------------------------------------------------------------------------------------------------------------

type Out = { state: State; effect?: Effect };
const to = (state: State, mode: Mode, effect?: Effect): Out => ({ state: { ...state, mode }, ...(effect ? { effect } : {}) });
/** Home with the cursor on the section last used (or on `i`). */
const home = (state: State, i = state.sec): Out => to(state, { kind: "home", i: Math.max(0, Math.min(i, state.menu.home.length - 1)) });
const out = (state: State): Out => ({ state });
export const ARM_MS = 3000;
const PAGE = 5;
/** The loss totals (blood loss, urine) get step buttons on Confirm. */
const isTotal = (node: AdjustNode) => node.field === "volume_ml";
const STEPS: { id: ScreenButton["id"]; label: string }[] = [{ id: "step:-50", label: "−50" }, { id: "step:50", label: "+50" }, { id: "step:100", label: "+100" }, { id: "step:250", label: "+250" }];

function store(state: State, pending: Pending, offsetMin: number, now: number): Out {
  if (state.noCase) return out(state); // no active case: nothing stores
  const seq = state.seq + 1;
  const clock = clockOf(now - offsetMin * 60000, state.tzMin);
  const done: Done = { seq, caseId: state.menu.caseId, line: pending.line, clock, status: "queued", undone: false };
  const next: State = { ...state, seq, done: [done, ...state.done] };
  return to(next, { kind: "result", result: "queued", line: pending.line, clock, entrySeq: seq, until_ms: now + RESULT_MS },
    { store: { caseId: state.menu.caseId, body: pending.body, t_offset_min: offsetMin, seq, line: pending.line } });
}

/** Back one level from a list: the parent list (or Home) with the list's own row selected. */
function backFrom(state: State, path: string[]): Out {
  if (!path.length) return home(state);
  const parent = path.slice(0, -1);
  const at = listAt(state.menu, parent).findIndex((n) => (n.kind === "list" || n.kind === "section") && n.id === path[path.length - 1]);
  return parent.length ? to(state, { kind: "list", path: parent, i: at + 1 }) : home(state, Math.max(at, 0));
}
/** Back from a Confirm: the list (or Home) it was opened from, with its row selected. */
function backFromConfirm(state: State, m: Extract<Mode, { kind: "confirm" }>): Out {
  const sec = state.menu.home.findIndex((n) => n.id === m.path[0] && n.direct);
  if (sec >= 0 && m.path.length === 1) return home(state, sec); // a total opened straight from Home goes straight back to Home
  if (!m.path.length) return home(state, Math.max(listAt(state.menu, m.path).findIndex((n) => (n as { id?: string }).id === m.id), 0));
  // The list it came from may be gone too (the whole menu changed): go to the nearest level that still exists, else Home on the section.
  for (let k = m.path.length; k >= 1; k--) {
    const prefix = m.path.slice(0, k);
    if (!pathExists(state.menu, prefix)) continue;
    const nodes = listAt(state.menu, prefix);
    const at = k === m.path.length ? nodes.findIndex((n) => (n as { id?: string }).id === m.id) : -1;
    return to(state, { kind: "list", path: prefix, i: at >= 0 ? at + 1 : nodes.length ? 1 : 0 });
  }
  return home(state);
}

/** `touch`: the item was tapped. An entry then opens Confirm; the knob's press stores it at once. */
function pressItem(state: State, item: Item, path: string[] | null, now: number, touch: boolean): Out {
  if (item.back) return backFrom(state, path ?? []);
  const node = item.node;
  if (!node) return out(state);
  if (node.kind === "section") {
    if (state.noCase && node.id !== caseSection(state.menu)) return out(state); // no active case: only the read-only Case section opens
    const at = (state.mode as { i: number }).i;
    const entered: State = { ...state, sec: at };
    const only = node.direct ? node.children[0] : undefined;
    if (only && only.kind === "adjust") return to(entered, { kind: "confirm", path: [node.id], id: only.id, option: only.index, offsetMin: 0, node: only });
    return to(entered, { kind: "list", path: [node.id], i: node.children.length ? 1 : 0 });
  }
  if (node.kind === "list") return to(state, { kind: "list", path: [...(path ?? []), node.id], i: node.children.length ? 1 : 0 });
  if (node.kind === "entry") return to(state, { kind: "confirm", path: path ?? [], id: node.id, option: 0, offsetMin: 0, node }); // a press or a tap on an entry always opens its Confirm; nothing stores from a list
  if (node.kind === "adjust") return to(state, { kind: "confirm", path: path ?? [], id: node.id, option: node.index, offsetMin: 0, node });
  if (node.kind === "last") return to(state, { kind: "last", i: 0 });
  return out(state); // the active-case row is read only
}

export const CASE_CLOSED = "case_closed";
function ack(state: State, input: Extract<Input, { type: "ack" }>): Out {
  const closed = !input.ok && input.error === CASE_CLOSED;
  const status: Done["status"] = input.ok ? "saved" : closed ? "closed" : "refused";
  const done = state.done.map((d) => (d.seq === input.seq ? { ...d, status, ids: input.ids ?? d.ids, error: input.error } : d));
  const m = state.mode;
  const line = closed ? "Not sent: case closed" : input.error;
  const mode: Mode = m.kind === "result" && m.entrySeq === input.seq ? { ...m, result: input.ok ? "saved" : "refused", ids: input.ids ?? m.ids, line: input.ok ? m.line : line ?? m.line } : m;
  return to({ ...state, done }, mode);
}

/** The server refused an undo: the entry stands again (it is back in Last) and the person sees the server's plain line on a red Result. */
function undoAck(state: State, input: Extract<Input, { type: "undo_ack" }>, now: number): Out {
  if (input.ok) return out(state);
  const done = state.done.map((d) => (d.seq === input.seq ? { ...d, undone: false } : d));
  return to({ ...state, done }, { kind: "result", result: "refused", line: input.error ?? "The entry was not undone.", clock: "", entrySeq: input.seq, until_ms: now + RESULT_MS, undo: true });
}

const keyOf = (node: Node): string => (node.kind === "last" || node.kind === "case" ? node.kind : node.id);
/** A new menu (firmware rule 1): replaces the menu, keeps the mode and the cursor's item. */
function refresh(state: State, menu: Menu, now: number): Out {
  const old = state.menu;
  const { noCase: _was, ...rest } = state;
  void _was;
  const next: State = { ...rest, menu };
  const m = state.mode;
  // A menu for another case is a case change (the OR Box set a new active case): an open Confirm or Offset is dropped, nothing confirmed for the old case is stored.
  if (menu.caseId !== old.caseId && (m.kind === "confirm" || m.kind === "offset")) return to(next, { kind: "notice", text: "Case changed", until_ms: now + NOTICE_MS });
  // An Offset is only a layer over the screen it came from: that screen is checked exactly like an open Confirm or list, and Offset keeps the result.
  if (m.kind === "offset") return to(next, { ...m, back: refreshedMode(old, menu, m.back, next.sec) });
  return to(next, refreshedMode(old, menu, m, next.sec));
}

/** The gateway says there is no active case: whatever could store is closed; Home says so. */
function noCase(state: State, now: number): Out {
  const next: State = { ...state, noCase: true };
  const m = state.mode;
  if (m.kind === "confirm" || m.kind === "offset" || (m.kind === "list" && m.path[0] !== caseSection(state.menu))) return to(next, { kind: "notice", text: "No active case", until_ms: now + NOTICE_MS });
  if (m.kind === "cancel") return to(next, { kind: "last", i: 0 });
  return out(next);
}

/** The mode after a menu refresh: Home and lists keep the cursor on the same item id; an open Confirm keeps its node (the body cannot change under the finger)
 *  and is marked gone when the item is no longer in the menu (nothing can be saved); a list that is gone falls back to Home on the section used. */
function refreshedMode(old: Menu, menu: Menu, m: Mode, sec: number): Mode {
  if (m.kind === "home") {
    const key = old.home[m.i] ? keyOf(old.home[m.i]) : null;
    const at = key === null ? -1 : menu.home.findIndex((n) => keyOf(n) === key);
    return { kind: "home", i: at >= 0 ? at : Math.max(0, Math.min(m.i, menu.home.length - 1)) };
  }
  if (m.kind === "list") {
    const before = listAt(old, m.path), after = listAt(menu, m.path);
    if (!after.length && before.length) return { kind: "home", i: Math.max(0, Math.min(sec, menu.home.length - 1)) };
    const key = m.i > 0 && before[m.i - 1] ? keyOf(before[m.i - 1]) : null;
    const at = key === null ? -1 : after.findIndex((n) => keyOf(n) === key);
    return { ...m, i: m.i === 0 ? 0 : at >= 0 ? at + 1 : Math.max(0, Math.min(m.i, after.length)) };
  }
  if (m.kind === "confirm") return confirmNode(menu, m.path, m.id) ? m : { ...m, gone: true };
  return m;
}

/** Back from Last 5 entries: the Case list, with the cursor on that row. */
function backToCase(state: State, kind: "last"): Out {
  const sec = state.menu.home.findIndex((s) => s.children.some((c) => c.kind === kind));
  if (sec < 0) return home(state);
  const row = state.menu.home[sec].children.findIndex((c) => c.kind === kind);
  return to({ ...state, sec }, { kind: "list", path: [state.menu.home[sec].id], i: row + 1 });
}

/** An Offset over a Confirm whose item vanished cannot store: a press or Save only returns to that Confirm ("This item changed, go back"). */
const offsetGone = (state: State, m: Extract<Mode, { kind: "offset" }>): boolean =>
  (m.back.kind === "confirm" && m.back.gone === true) || (!!m.src && !listAt(state.menu, m.src.path).some((n) => (n as { id?: string }).id === m.src!.id));
/** Where an Offset over a vanished item returns: the Confirm it came from (marked gone), or the nearest list level that still exists, else Home on the section. */
function offsetBack(state: State, m: Extract<Mode, { kind: "offset" }>): Out {
  if (!m.src || m.back.kind === "confirm") return to(state, m.back);
  for (let k = m.src.path.length; k >= 1; k--) {
    const prefix = m.src.path.slice(0, k);
    if (!pathExists(state.menu, prefix)) continue;
    const nodes = listAt(state.menu, prefix);
    return to(state, { kind: "list", path: prefix, i: nodes.length ? Math.min(Math.max(k === m.src.path.length && m.back.kind === "list" ? m.back.i : 1, 1), nodes.length) : 0 });
  }
  return home(state);
}

const undoSeq = (state: State, seq: number): Out => to({ ...state, done: state.done.map((d) => (d.seq === seq ? { ...d, undone: true } : d)) }, { kind: "home", i: Math.max(0, Math.min(state.sec, state.menu.home.length - 1)) }, { undo: seq });

/** The node a Confirm shows: an adjust node (amount) or an entry node (tapped). */
function confirmNode(menu: Menu, path: string[], id: string): AdjustNode | EntryNode | undefined {
  return listAt(menu, path).find((n): n is AdjustNode | EntryNode => (n.kind === "adjust" || n.kind === "entry") && n.id === id);
}
const pendingOf = (node: AdjustNode | EntryNode, option: number): Pending =>
  node.kind === "entry" ? { label: node.label, line: node.line, body: node.body } : { label: node.label, line: fill(node.line_template, node.options[option]), body: bodyWith(node, node.options[option]) };

/** Swipes move and go back; they never reach store() or an undo. */
function swipe(state: State, dir: "left" | "right" | "up" | "down"): Out {
  const m = state.mode;
  const items = itemsOf(state) ?? [];
  const sign = dir === "up" ? 1 : -1;
  if (dir === "right") {
    if (m.kind === "list") return backFrom(state, m.path);
    if (m.kind === "confirm") return backFromConfirm(state, m);
    if (m.kind === "offset") return to(state, m.back);
    if (m.kind === "cancel") return to(state, { kind: "last", i: 0 });
    if (m.kind === "home") return state.menu.home.length ? home(state, wrap(m.i + 1, state.menu.home.length)) : out(state); // next section
    if (m.kind === "last") return backToCase(state, "last");
    if (m.kind === "result") return home(state);
    return out(state);
  }
  if (dir === "left") {
    if (m.kind !== "home") return out(state);
    return state.menu.home.length ? home(state, wrap(m.i - 1, state.menu.home.length)) : out(state); // previous section
  }
  if (m.kind === "confirm") {
    const node = m.node;
    return node.kind === "adjust" && !m.gone ? to(state, { ...m, option: Math.min(node.options.length - 1, Math.max(0, m.option + sign)) }) : out(state);
  }
  if (m.kind === "offset") return to(state, { ...m, i: wrap(m.i + sign, items.length) });
  if (m.kind === "home") return items.length ? to(state, { ...m, i: wrap(m.i - sign, items.length) }) : out(state); // one section: up = previous, down = next
  if (m.kind === "list" || m.kind === "last") return items.length ? to(state, { ...m, i: wrap(m.i + sign * PAGE, items.length) } as Mode) : out(state);
  return out(state);
}

function button(state: State, id: Extract<Input, { type: "button" }>["id"], now: number): Out {
  const m = state.mode;
  if (m.kind === "confirm") {
    const node = m.node;
    if (id === "back") return backFromConfirm(state, m);
    if (m.gone) return out(state);
    if (id === "save") return store(state, pendingOf(node, m.option), m.offsetMin, now);
    // A step button changes the value only (never stores): clamped to the options range, landing on the nearest option.
    if (id.startsWith("step:") && node.kind === "adjust" && isTotal(node)) {
      const want = node.options[m.option] + Number(id.slice(5));
      let best = 0;
      node.options.forEach((v, k) => { if (Math.abs(v - want) < Math.abs(node.options[best] - want)) best = k; });
      return to(state, { ...m, option: best });
    }
  } else if (m.kind === "offset") {
    if (id === "save") return offsetGone(state, m) ? offsetBack(state, m) : store(state, m.pending, state.menu.offsets[m.i] ?? 0, now);
  } else if (m.kind === "result") {
    if (id === "undo" && m.result !== "refused") return m.arm && now < m.arm ? undoSeq(state, m.entrySeq) : to(state, { ...m, arm: now + ARM_MS });
  } else if (m.kind === "cancel") {
    if (id === "cancel") return to({ ...state, done: state.done.map((d) => (d.seq === m.seq ? { ...d, undone: true } : d)) }, { kind: "last", i: 0 }, { undo: m.seq });
    if (id === "keep") return to(state, { kind: "last", i: 0 });
  }
  return out(state);
}

export function step(state: State, input: Input, now_ms: number): Out {
  if (input.type === "ack") return ack(state, input);
  if (input.type === "undo_ack") return undoAck(state, input, now_ms);
  if (input.type === "menu") return refresh(state, input.menu, now_ms);
  if (input.type === "no_case") return noCase(state, now_ms);
  const m = state.mode;
  // "Case changed": ends by itself after 3 s; any input leaves it at once (and does nothing else).
  if (m.kind === "notice") return input.type === "tick" && now_ms < m.until_ms ? out(state) : home(state);
  // The undo window is checked now, not only on a tick: after 10 s any input just leaves the Result (a hold does not undo).
  if (m.kind === "result" && input.type !== "tick" && now_ms >= m.until_ms) return home(state);
  if (input.type === "tick") {
    if (m.kind !== "result") return out(state);
    if (now_ms >= m.until_ms) return home(state);
    return m.arm && now_ms >= m.arm ? to(state, { ...m, arm: null }) : out(state);
  }
  if (input.type === "swipe") return swipe(state, input.dir);
  if (input.type === "button") return button(state, input.id, now_ms);

  // The result screen: hold undoes, any turn, press or tap leaves.
  if (m.kind === "result") {
    if (input.type === "hold") return m.result === "refused" ? home(state) : undoSeq(state, m.entrySeq);
    return input.type === "turn" || input.type === "press" || input.type === "tap" ? home(state) : out(state);
  }

  if (m.kind === "confirm") {
    const node = m.node;
    // The item vanished: the knob's press and hold go Back (touch is never the only way out); a turn or a touch hold does nothing.
    if (m.gone) return input.type === "press" || input.type === "hold" ? backFromConfirm(state, m) : out(state);
    if (input.type === "turn") return node.kind === "adjust" ? to(state, { ...m, option: Math.min(node.options.length - 1, Math.max(0, m.option + input.dir)) }) : out(state);
    if (input.type === "press") return store(state, pendingOf(node, m.option), m.offsetMin, now_ms);
    if (input.type === "hold" || input.type === "touchHold") return to(state, { kind: "offset", pending: pendingOf(node, m.option), i: 0, back: m });
    return out(state); // a tap on the body of Confirm does nothing; "Save" is a button
  }

  if (m.kind === "cancel") {
    if (input.type === "press") return to({ ...state, done: state.done.map((d) => (d.seq === m.seq ? { ...d, undone: true } : d)) }, { kind: "last", i: 0 }, { undo: m.seq });
    return input.type === "turn" || input.type === "hold" ? to(state, { kind: "last", i: 0 }) : out(state);
  }

  const items = itemsOf(state) ?? [];
  const i = (m as { i: number }).i;
  const setI = (n: number): Mode => ({ ...(m as Mode & { i: number }), i: n }) as Mode;

  if (input.type === "turn") return items.length ? to(state, setI(wrap(i + input.dir, items.length))) : out(state);

  if (input.type === "tap") {
    const pos = input.index;
    if (pos < 0 || pos >= items.length) return out(state);
    const base = { ...state, mode: setI(pos) };
    if (m.kind === "home") return pressItem(base, items[pos], null, now_ms, true);
    if (m.kind === "list") return pressItem(base, items[pos], m.path, now_ms, true);
    if (m.kind === "offset") return to(state, setI(pos)); // selects; "Save" stores
    if (m.kind === "last") { const d = standing(state)[pos]; return d && d.status !== "closed" && !state.noCase ? to(state, { kind: "cancel", seq: d.seq }) : out(state); }
    return out(state);
  }

  if (input.type === "press") {
    if (m.kind === "home") return pressItem(state, items[i], null, now_ms, false);
    if (m.kind === "list") return pressItem(state, items[i], m.path, now_ms, false);
    if (m.kind === "offset") return offsetGone(state, m) ? offsetBack(state, m) : store(state, m.pending, state.menu.offsets[i] ?? 0, now_ms);
    if (m.kind === "last") { const d = standing(state)[i]; return d && d.status !== "closed" && !state.noCase ? to(state, { kind: "cancel", seq: d.seq }) : out(state); }
    return out(state);
  }

  if (input.type === "hold" || input.type === "touchHold") {
    if (m.kind === "offset") return input.type === "hold" ? to(state, m.back) : out(state);
    if (m.kind === "home" || m.kind === "list") {
      const item = items[i];
      if (item?.node?.kind === "entry") { const n = item.node as EntryNode; return to(state, { kind: "offset", pending: { label: n.label, line: n.line, body: n.body }, i: 0, back: m, src: { path: m.kind === "list" ? m.path : [], id: n.id } }); }
      return out(state);
    }
    if (m.kind === "last") return input.type === "hold" ? backToCase(state, "last") : out(state);
  }
  return out(state);
}

// ---- the screen -------------------------------------------------------------------------------------------------------------------

export type ScreenItem = { index: number; text: string; selected: boolean };
/** A Home section for the icon ring. `total`: the current running total of a loss section (mL), shown in the centre as "so far N mL" while it is selected. */
export type ScreenSection = { index: number; label: string; icon: string; selected: boolean; total?: number };
export type ScreenButton = { id: Extract<Input, { type: "button" }>["id"]; label: string };
export type Screen = {
  /** The case label: on every screen. */
  header: string;
  title: string;
  /** Home only: every section of the ring, in order, for the icon ring. */
  sections?: ScreenSection[];
  /** A window of at most 5 items around the selected one. `index` is the absolute index (use it for `tap`). */
  items: ScreenItem[];
  selected: number;
  hint: string;
  /** The big line of Confirm, Result and CancelConfirm. */
  value?: string;
  /** On-screen buttons (the only touch targets that store, undo or cancel). */
  buttons: ScreenButton[];
  ring: "green" | "amber" | "red" | null;
};

const WINDOW = 5;
export function screen(state: State): Screen {
  const m = state.mode;
  const header = state.noCase ? "" : state.menu.case.label;
  const windowOf = (all: Item[], sel: number): ScreenItem[] => {
    const start = Math.max(0, Math.min(all.length - WINDOW, sel - 2));
    return all.slice(start, start + WINDOW).map((item, k) => ({ index: start + k, text: item.text, selected: start + k === sel }));
  };
  const base = { header, items: [] as ScreenItem[], selected: 0, buttons: [] as ScreenButton[], ring: null as Screen["ring"] };
  switch (m.kind) {
    case "home": case "list": {
      const all = itemsOf(state) ?? [];
      const node = all[m.i]?.node;
      const hint = state.noCase && m.kind === "home" ? "waiting for the OR Box" : state.menu.signed && m.kind === "home" ? "entries are refused" : !node ? "press: back" : node.kind === "entry" ? "press: store · hold: time" : node.kind === "adjust" ? "press: set amount" : "press: open";
      const title = m.kind === "home" ? (state.noCase ? "No active case" : state.menu.signed ? "Record signed" : "Menu") : (listAt(state.menu, m.path.slice(0, -1)).find((n) => (n.kind === "list" || n.kind === "section") && n.id === m.path[m.path.length - 1]) as ListNode | SectionNode | undefined)?.label ?? "Menu";
      if (m.kind === "home") {
        const total = (s: SectionNode) => { const c = s.direct ? s.children[0] : undefined; return c && c.kind === "adjust" ? { value: c.options[c.index], unit: c.unit_label } : undefined; };
        const sections: ScreenSection[] = state.menu.home.map((s, k) => ({ index: k, label: s.label, icon: s.icon, selected: k === m.i, ...(total(s) ? { total: total(s)!.value } : {}) }));
        const here = state.menu.home[m.i];
        const t = here ? total(here) : undefined;
        return { ...base, title, items: windowOf(all, m.i), selected: m.i, hint, sections, ...(t ? { value: `so far ${t.value} ${t.unit}` } : {}) };
      }
      return { ...base, title, items: windowOf(all, m.i), selected: m.i, hint };
    }
    case "confirm": {
      const node = m.node;
      if (m.gone) return { ...base, title: "Confirm", hint: "swipe right: back", value: "This item changed, go back", buttons: [{ id: "back", label: "Back" }] };
      const value = pendingOf(node, m.option).line;
      return { ...base, title: "Confirm", hint: "press: store · hold: time", value, buttons: [...(node.kind === "adjust" && isTotal(node) ? STEPS : []), { id: "save", label: "Save" }, { id: "back", label: "Back" }] };
    }
    case "offset": return { ...base, title: "When?", items: windowOf(itemsOf(state) ?? [], m.i), selected: m.i, hint: "press: store · hold: back", value: m.pending.line, buttons: [{ id: "save", label: "Save" }] };
    case "result": return { ...base, title: m.undo ? "Not undone" : m.result === "saved" ? "Saved" : m.result === "queued" ? "Queued" : "Not saved", hint: m.result === "refused" ? "press: leave" : "hold: undo", value: m.result === "refused" ? m.line : `${m.line} at ${m.clock}`, buttons: m.result === "refused" ? [] : [{ id: "undo", label: m.arm ? "Undo — sure?" : "Undo" }], ring: m.result === "saved" ? "green" : m.result === "queued" ? "amber" : "red" };
    case "last": { const all = itemsOf(state) ?? []; return { ...base, title: "Last entries", items: all.length ? windowOf(all, m.i) : [{ index: 0, text: "None yet", selected: true }], selected: m.i, hint: "press: choose · hold: leave" }; }
    case "cancel": { const d = state.done.find((x) => x.seq === m.seq); return { ...base, title: "Cancel this entry?", hint: "press: cancel entry", value: d ? `${d.clock} ${d.line}` : "", buttons: [{ id: "cancel", label: "Cancel entry" }, { id: "keep", label: "Back" }] }; }
    case "notice": return { ...base, title: m.text, hint: "", ring: "amber" };
  }
}
