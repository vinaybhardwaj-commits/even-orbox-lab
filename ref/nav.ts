// The navigation of the OR Box Knob, as pure code with no I/O. The firmware follows this file rule for rule; golden.json (written by nav.test.mjs) holds the sequences it is checked against.
// initial(menu, { done }) -> State; step(state, input, now_ms) -> { state, effect? }; screen(state) -> what the round screen draws.
//
// FIRMWARE RULES for the host (the gateway link) around this file:
//  1. The knob is bound to one OT and never switches case. The gateway pushes { type: "menu" } for the OT's active case (and again after a change), or { type: "no_case" }.
//     Fetch the menu again after every store ack and undo ack, and every 30 s while idle; give every request an id and drop a reply that is not the newest request's.
//     A menu for the case on screen replaces state.menu and changes nothing else: the mode, the Result and its undo window (until_ms, arm) stay, and a cursor on Home or in a
//     list stays on the same item id when that item is still there (else it is clamped, or the screen falls back to Home). An open Confirm keeps the node it was opened with;
//     if that item is no longer in the menu the Confirm says "This item changed, go back" and cannot be saved.
//     A menu for ANOTHER caseId is a case change: an open Confirm or Offset is dropped, "Case changed" shows for 3 s, then Home on the same section. Nothing confirmed for the old case
//     is stored after that. The Result of the last entry keeps its undo window; the undo goes by the entry's own seq and case.
//     { type: "no_case" }: Home says "No active case" and nothing opens into anything that can store (only the Case section, read only; a row of Last that needs a look
//     still opens). Turning still works.
//     ENTRIES. Every store effect gets one answer, { type: "ack" }. ok true: status saved, also for an entry that was held. ok false, whatever the error
//     ("case_closed", "record_signed" or a plain sentence): status HELD. That is final. The knob keeps the entry and never deletes it by itself; only a later ok, or
//     a person on the held screen, ends it.
//     A refusal shows at once only where the person is looking at that entry: its queued or saved Result turns into "Not sent" (with 10 s again), its Cancel screen
//     becomes the held screen (with `since` = now, so a press cannot remove the only copy), its held screen shows the new reason. A repeated refusal changes nothing
//     in the mode. A later ok turns an open held screen, or a refused Result, into the "Saved" Result with 10 s from then.
//     An answer replaces no other screen but Home's own message (below): a person may be in the middle of something there.
//     NEEDS A LOOK: a row that is not undone and is held, or has `stands` (rule 3). HOME TELLS BY ITSELF, ONCE: on a tick on Home, when no hand touched the knob for
//     QUIET_MS (1.5 s; or `hand` is not set, or lies in the future), the rows that need a look and are not `told` are all marked told and one red notice shows (the row itself for one, their number for more), until a hand touches the knob. Then Home comes back
//     with its cursor where it was. That notice is OUT OF DATE when an answer (ack or undo_ack) leaves fewer rows that need a look, and when the case on screen becomes
//     another one or none (menu, no_case): every row that needs a look loses `told`, the mode is Home with its cursor where it was, and the next tick tells what is
//     left, in the right words. A KNOB LEFT on a list, Last or a held screen tells too: on a tick, when a row that needs a look is not `told` and now - `hand` is
//     IDLE_MS (60 s) or more (so not when `hand` is not set or lies in the future), the mode is Home with its cursor on `sec`, and the next tick tells. Confirm, Offset
//     and Cancel stay however long: they are begun and not finished, and an empty Home would look as if it had been done. A held screen with `since` that no hand has
//     touched after its first READ_MS (`hand` not set, or earlier than `since` + READ_MS) is a message and stays.
//     A MESSAGE NAMES THE CASE when it is another one: for a held row whose case is not on screen (or with no active case) and whose label is known, the line
//     "Kept in Case, Last 5 entries" is "Case: <label>" instead, in the notice and in the refused Result (which reads its row at each drawing). `told` is also set when a refusal arrives while the Result, held screen or Cancel screen of that entry is open, and when a held row is opened. A
//     repeated refusal keeps it; an ok removes it.
//     LAST lists first every row that needs a look (newest first, any case, no limit), marked `held` (the host draws it in amber), then at most 5 other entries of
//     the case on screen that are not undone. The title, and the row that opens it, say how many need a look. A press or a tap on a held row opens the held screen
//     (entry, reason, case). There the knob's hold removes; a press or a turn goes back (a press never removes). By touch: Remove twice within 3 s removes; Back or
//     swipe right goes back. Last keeps its cursor on the same entry when an answer or a menu changes its rows. A new menu or "no_case" leaves the held screen open.
//     THE HOST'S COPY. After a restart it puts back what is still on the knob through initial(menu, { done }), newest first, all without `told`: waiting entries as
//     queued, refused ones as held with `error`, one with a cancel that waits as undone, a refused cancel with `stands`. `label` is the case on screen at the press.
//     Only the newest 60 rows that are saved, not undone and without `stands` are kept (cut at a store).
//     HANDS. An input of the hands is every input but a tick and the host's events (turn, press, hold, touchHold, tap, swipe, button). `hand` is the time of the last
//     one, also of one that did nothing.
//     A MESSAGE CANNOT BE MISSED. For READ_MS (1 s) after it came up, a message takes no input of the hands: such an input was on its way for the screen before. An
//     input counts from its beginning: a hold or touchHold began HOLD_MS before its event. A message is: any notice, a refused Result, and a held screen with
//     `since`. It came up at until_ms - RESULT_MS (refused Result, notice with a body), until_ms - NOTICE_MS (notice without one), or `since` (held screen). When now
//     lies before that start, the clock was put back, and nothing is ignored. Ticks and the host's events work as always. Home's own notice (the one with `i`) and a refused Result stand until a hand touches the knob: a tick at or after until_ms only sets `calm` (the red
//     ring goes, the words stay), and the hands do the same before and after until_ms. A hold on a refused Result opens the held screen of that entry when its row
//     is still held (there a hold removes it), else it goes Home.
//  2. Every input but a tick on a Result that is not refused and has passed its 10 s (now_ms >= until_ms) only leaves the Result: the undo window is checked at the
//     moment of the input, never only on a tick, so a coarse tick cannot undo late.
//  3. CANCELS. The effect { undo: seq } asks the host to cancel a stored entry, or to remove a held one. The host deletes its own copy of an entry by itself only
//     when it is certain that the server does not have it (never sent, or refused and not sent again since), and then answers undo_ack ok itself. Else it keeps the
//     undo until the next answer, and sends it after an ok.
//     Answer with { type: "undo_ack", seq, ok, error? }. ok true removes the row of an entry that is undone, and also a row with `stands` that is not held (the cancel
//     went out twice, the first answer a refusal, the second an ok). ok false (for example a signed record): the entry stands in the record although a
//     person cancelled it. The row comes back with `stands` = the reason (a held one comes back held). This changes no screen by itself: Home tells it (rule 1). A press or a
//     tap on that row in Last shows its "Not undone" notice, makes it an ordinary row again and gives the effect { seen: seq }: the host forgets the refused cancel.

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
export type Effect = { store: StoreEffect } | { undo: number } | { seen: number };

export type Done = { seq: number; caseId: string; line: string; clock: string; status: "queued" | "saved" | "held"; ids?: string[]; error?: string; undone: boolean; /** The label of the case on screen at the press. */ label?: string; /** A cancel was refused: the entry stands in the record, and this is why. */ stands?: string; /** The knob has shown that this row needs a look. */ told?: true };
export type Pending = { label: string; line: string; body: KnobBody };

export type Mode =
  | { kind: "home"; i: number }
  /** `path` is the ids of the lists opened from Home; index 0 of a list is "‹ Back". */
  | { kind: "list"; path: string[]; i: number }
  /** `node` is the node the Confirm was opened with; a menu refresh never changes it. `gone`: the item is no longer in the menu (nothing can be saved). */
  | { kind: "confirm"; path: string[]; id: string; option: number; offsetMin: number; node: AdjustNode | EntryNode; gone?: true }
  /** `src`: set when the Offset was opened from a list row: the list path and row id, checked against the menu before anything is stored. */
  | { kind: "offset"; pending: Pending; i: number; back: Mode; src?: { path: string[]; id: string } }
  | { kind: "result"; result: "saved" | "queued" | "refused"; line: string; clock: string; ids?: string[]; entrySeq: number; until_ms: number; /** The Undo button was tapped once: a second tap before this time undoes. */ arm?: number | null; /** A refused Result past its 10 s: the words stay, the red ring goes. */ calm?: true }
  | { kind: "last"; i: number }
  | { kind: "cancel"; seq: number }
  /** A held (not sent) entry. `arm`: Remove was tapped once: a second tap before this time removes. */
  | { kind: "held"; seq: number; arm?: number | null; /** When it replaced the Cancel screen by itself: for READ_MS from then it takes no input of the hands. */ since?: number }
  /** "Case changed" (or no active case) for 3 s; with a `body`, an entry that needs a look, for 10 s (with `i` until a hand touches the knob). Then Home on the section used. Any input leaves it, after READ_MS. */
  | { kind: "notice"; text: string; until_ms: number; body?: string; /** The place of the cursor on Home, when Home showed this by itself: it goes back there. */ i?: number; /** Home's own message past its 10 s: the words stay, the red ring goes. */ calm?: true };

/** `sec`: the Home section last entered (the cursor returns to it after a store, an undo, a Result timeout, or leaving Last or Case). */
export type State = { menu: Menu; tzMin: number; seq: number; done: Done[]; mode: Mode; sec: number; /** The gateway said there is no active case. */ noCase?: true; /** The time of the last input of the hands. */ hand?: number };

export const NOTICE_MS = 3000;
/** `done`: the entries still on the knob after a restart, newest first. */
export const initial = (menu: Menu, opts: { tzMin?: number; seq?: number; done?: Done[] } = {}): State =>
  ({ menu, tzMin: opts.tzMin ?? 330, seq: opts.seq ?? 0, done: opts.done ?? [], mode: { kind: "home", i: 0 }, sec: 0 });

// ---- the items of a screen ----------------------------------------------------------------------------------------------------

type Item = { text: string; node?: Node; back?: true; held?: true };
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
/** The entry was not sent, or it stands in the record although it was cancelled. */
const needsLook = (d: Done): boolean => !d.undone && (d.status === "held" || d.stands !== undefined);
/** " · 2 not sent", the ending of the title of Last and of the row that opens it; "" when nothing needs a look. */
function lookText(state: State): string {
  const look = state.done.filter(needsLook);
  if (!look.length) return "";
  const held = look.filter((d) => d.status === "held").length;
  return ` · ${look.length} ${held === look.length ? "not sent" : held ? "to check" : "not undone"}`;
}
const nodeText = (node: Node, state: State): string => (node.kind === "last" ? `Last 5 entries${lookText(state)}` : node.kind === "case" ? (state.noCase ? "No active case" : state.menu.case.label) : node.kind === "list" ? `${node.label} ›` : node.label);
const asItems = (nodes: Node[], state: State): Item[] => nodes.map((node) => ({ text: nodeText(node, state), node }));

/** Last: first every row that needs a look (any case, no limit), then at most 5 other entries of the case on screen that are not undone. Both newest first. */
const lastRows = (state: State): Done[] => [...state.done.filter(needsLook), ...state.done.filter((d) => !needsLook(d) && !d.undone && d.caseId === state.menu.caseId).slice(0, 5)];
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
  // The round screen cuts a long row at its end, so a row that needs a look has no extra words: its colour, the title and the hint say what it is.
  if (m.kind === "last") return lastRows(state).map((d) => ({ text: `${d.clock} ${d.line}`, ...(needsLook(d) ? { held: true as const } : {}) }));
  return null;
}

// ---- the step ---------------------------------------------------------------------------------------------------------------------

type Out = { state: State; effect?: Effect };
const to = (state: State, mode: Mode, effect?: Effect): Out => ({ state: { ...state, mode }, ...(effect ? { effect } : {}) });
/** Home with the cursor on the section last used (or on `i`). */
const home = (state: State, i = state.sec): Out => to(state, { kind: "home", i: Math.max(0, Math.min(i, state.menu.home.length - 1)) });
const out = (state: State): Out => ({ state });
export const ARM_MS = 3000;
export const READ_MS = 1000;
export const QUIET_MS = 1500;
export const IDLE_MS = 60000;
/** No hand touched the knob for `ms`. A time in the future means that the clock was put back. */
const noHand = (state: State, now: number, ms: number): boolean => state.hand === undefined || state.hand > now || now - state.hand >= ms;
/** A list, Last or a held screen that was touched and then left for IDLE_MS. A held screen that replaced the Cancel screen and was not touched since it could be read is a message. */
const leftAlone = ({ mode: m, hand }: State, now: number): boolean =>
  hand !== undefined && now - hand >= IDLE_MS && (m.kind === "list" || m.kind === "last" || (m.kind === "held" && (m.since === undefined || hand >= m.since + READ_MS)));
/** This mode is a message, and the input of the hands began before it had stood for READ_MS. */
function justCameUp(m: Mode, input: Input, now: number): boolean {
  const since = m.kind === "notice" ? m.until_ms - (m.body === undefined ? NOTICE_MS : RESULT_MS) : m.kind === "result" && m.result === "refused" ? m.until_ms - RESULT_MS : m.kind === "held" ? m.since : undefined;
  const began = input.type === "hold" || input.type === "touchHold" ? now - HOLD_MS : now;
  return since !== undefined && now >= since && began < since + READ_MS;
}
const PAGE = 5;
/** The loss totals (blood loss, urine) get step buttons on Confirm. */
const isTotal = (node: AdjustNode) => node.field === "volume_ml";
const STEPS: { id: ScreenButton["id"]; label: string }[] = [{ id: "step:-50", label: "−50" }, { id: "step:50", label: "+50" }, { id: "step:100", label: "+100" }, { id: "step:250", label: "+250" }];

/** How many rows of plainly stored entries the knob keeps: `done` must not grow for as long as it is on. */
const KEEP = 60;
/** Cuts the oldest plain rows (saved, not undone, without `stands`) beyond KEEP. Every other row stays. */
function capped(done: Done[]): Done[] {
  let plain = 0;
  return done.filter((d) => d.status !== "saved" || d.undone || d.stands !== undefined || ++plain <= KEEP);
}

function store(state: State, pending: Pending, offsetMin: number, now: number): Out {
  if (state.noCase) return out(state); // no active case: nothing stores
  const seq = state.seq + 1;
  const clock = clockOf(now - offsetMin * 60000, state.tzMin);
  const done: Done = { seq, caseId: state.menu.caseId, line: pending.line, clock, status: "queued", undone: false, label: state.menu.case.label };
  const next: State = { ...state, seq, done: capped([done, ...state.done]) };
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
export const RECORD_SIGNED = "record_signed";
/** The reason of a refusal in the words of the screen. */
// The server's text goes into a screen whose lines mean something, so its own line breaks and tabs become spaces.
export const reasonOf = (error?: string): string => (error === CASE_CLOSED ? "case closed" : error === RECORD_SIGNED ? "record signed" : error?.replace(/[\u0000-\u001f\u007f]+/g, " ") || "refused");
const setRow = (state: State, seq: number, patch: Partial<Done>): State => ({ ...state, done: state.done.map((d) => (d.seq === seq ? { ...d, ...patch } : d)) });
/** Under a refusal: where the entry is now. */
const KEPT = "Kept in Case, Last 5 entries";
/** The case on screen; null with no active case. */
const onScreen = (state: State): string | null => (state.noCase ? null : state.menu.caseId);
/** The words for a row that needs a look: the heading and three lines. A held row of another case names it, so nobody enters the dose again for the patient on the table. */
function noticeOf(d: Done, state: State): { text: string; body: string } {
  const head = `${d.clock} ${d.line}`;
  if (d.status === "held") return { text: "Not sent", body: `${head}\n${d.caseId !== onScreen(state) && d.label ? `Case: ${d.label}` : KEPT}\nReason: ${reasonOf(d.error)}` };
  return { text: "Not undone", body: `${head}\nReason: ${d.stands}${d.label ? `\nCase: ${d.label}` : ""}` };
}
/** The host's answer for an entry: ok stores it, anything else holds it on the knob. */
function ack(state: State, input: Extract<Input, { type: "ack" }>, now: number): Out {
  const m = state.mode;
  // The person is looking at this entry, so a refusal of it counts as told.
  const watched = (m.kind === "result" && m.entrySeq === input.seq) || ((m.kind === "held" || m.kind === "cancel") && m.seq === input.seq);
  const status: Done["status"] = input.ok ? "saved" : "held";
  const done = state.done.map((d): Done => (d.seq === input.seq ? { ...d, status, ids: input.ids ?? d.ids, error: input.ok ? undefined : input.error, told: !input.ok && (watched || d.told) ? true : undefined } : d));
  const next: State = { ...state, done };
  const entry = done.find((d) => d.seq === input.seq);
  // The held screen of this entry: stored after all, so it becomes the Result. Refused again, it stays and shows the new reason.
  if (m.kind === "held" && m.seq === input.seq && input.ok && entry)
    return to(next, { kind: "result", result: "saved", line: entry.line, clock: entry.clock, ids: entry.ids, entrySeq: entry.seq, until_ms: now + RESULT_MS });
  // The Cancel screen of an entry that is refused just now: it becomes the held screen, so the person sees what happened and a press cannot remove the only copy.
  if (m.kind === "cancel" && m.seq === input.seq && !input.ok) return to(next, { kind: "held", seq: m.seq, since: now });
  if (m.kind !== "result" || m.entrySeq !== input.seq) return to(next, m);
  // A refusal starts the 10 s again, so there is time to read it. A repeated one changes nothing: the words come from the row.
  if (!input.ok) return to(next, m.result === "refused" ? m : { ...m, result: "refused", ids: input.ids ?? m.ids, until_ms: now + RESULT_MS });
  const ids = input.ids ?? m.ids;
  // Stored after all: a new Result with the whole 10 s, without what the refused one had (`calm`, `arm`).
  if (m.result === "refused") return to(next, { kind: "result", result: "saved", line: m.line, clock: m.clock, ids, entrySeq: m.entrySeq, until_ms: now + RESULT_MS });
  return to(next, { ...m, result: "saved", ids });
}

/** The answer for a cancel. ok: the row is finished with. Refused: the entry stands although a person cancelled it, so the row comes back. No screen changes here. */
function undoAck(state: State, input: Extract<Input, { type: "undo_ack" }>): Out {
  // An ok also ends a refused cancel: the cancel went out twice and the second send worked.
  const mine = (d: Done) => d.seq === input.seq && (d.undone || (input.ok && d.stands !== undefined && d.status !== "held"));
  if (input.ok) return out({ ...state, done: state.done.filter((d) => !mine(d)) });
  // A held entry is not in the record: it comes back as held, with nothing to add.
  return out({ ...state, done: state.done.map((d) => (mine(d) ? { ...d, undone: false, ...(d.status === "held" ? {} : { stands: reasonOf(input.error), told: undefined }) } : d)) });
}

/** Home (with its cursor on `i`) tells by itself, once, that rows need a look. */
function tell(state: State, i: number, now: number): Out {
  const news = state.done.filter((d) => needsLook(d) && !d.told);
  if (!news.length) return out(state);
  const next: State = { ...state, done: state.done.map((d): Done => (news.includes(d) ? { ...d, told: true } : d)) };
  const words = news.length === 1 ? noticeOf(news[0], state) : { text: `${news.length} entries to check`, body: "See Case, Last 5 entries" };
  return to(next, { kind: "notice", ...words, until_ms: now + RESULT_MS, i });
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

const markUndone = (state: State, seq: number): State => setRow(state, seq, { undone: true });
const undoSeq = (state: State, seq: number): Out => to(markUndone(state, seq), { kind: "home", i: Math.max(0, Math.min(state.sec, state.menu.home.length - 1)) }, { undo: seq });
/** Back to the top of Last. */
const backToLast = (state: State): Out => to(state, { kind: "last", i: 0 });
/** Cancel a stored entry, or remove a held one: mark it undone, back to Last, tell the host. */
const undoFromLast = (state: State, seq: number): Out => to(markUndone(state, seq), { kind: "last", i: 0 }, { undo: seq });
/** A press or a tap on a row of Last. A row that needs a look opens what it has to say, also with no active case; another can be cancelled only with an active case. */
function openRow(state: State, d: Done | undefined, now: number): Out {
  if (!d) return out(state);
  if (d.status === "held") return to(setRow(state, d.seq, { told: true }), { kind: "held", seq: d.seq });
  // A refused cancel is said once more in full; after that the row is an ordinary one.
  if (d.stands !== undefined) return to(setRow(state, d.seq, { stands: undefined, told: undefined }), { kind: "notice", ...noticeOf(d, state), until_ms: now + RESULT_MS }, { seen: d.seq });
  return state.noCase ? out(state) : to(state, { kind: "cancel", seq: d.seq });
}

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
    if (m.kind === "cancel" || m.kind === "held") return backToLast(state);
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
    if (id === "cancel") return undoFromLast(state, m.seq);
    if (id === "keep") return backToLast(state);
  } else if (m.kind === "held") {
    if (id === "undo") return m.arm && now < m.arm ? undoFromLast(state, m.seq) : to(state, { ...m, arm: now + ARM_MS });
    if (id === "keep") return backToLast(state);
  }
  return out(state);
}

/** An answer or a menu can change the rows of Last while it is open: the cursor stays on the same entry (or on the nearest row when that entry has left the list). */
function sameRow(before: State, after: Out): Out {
  const m = after.state.mode;
  if (before.mode.kind !== "last" || m.kind !== "last") return after;
  const seq = lastRows(before)[before.mode.i]?.seq;
  const rows = lastRows(after.state);
  const at = rows.findIndex((d) => d.seq === seq);
  return to(after.state, { kind: "last", i: at >= 0 ? at : Math.max(0, Math.min(m.i, rows.length - 1)) }, after.effect);
}

/** Home's own message is out of date when a row is settled or another case (or none) is on screen: Home tells again what is left. */
function upToDate(before: State, after: Out): Out {
  const m = after.state.mode;
  if (m.kind !== "notice" || m.i === undefined || (onScreen(after.state) === onScreen(before) && after.state.done.filter(needsLook).length >= before.done.filter(needsLook).length)) return after;
  return home({ ...after.state, done: after.state.done.map((d): Done => (needsLook(d) ? { ...d, told: undefined } : d)) }, m.i);
}

export function step(state: State, input: Input, now_ms: number): Out {
  if (input.type === "ack") return upToDate(state, sameRow(state, ack(state, input, now_ms)));
  if (input.type === "undo_ack") return upToDate(state, sameRow(state, undoAck(state, input)));
  if (input.type === "menu") return upToDate(state, sameRow(state, refresh(state, input.menu, now_ms)));
  if (input.type === "no_case") return upToDate(state, noCase(state, now_ms));
  const m = state.mode;
  if (input.type !== "tick") {
    state = { ...state, hand: now_ms }; // the one place: every input of the hands, also one that does nothing
    if (justCameUp(m, input, now_ms)) return out(state);
  }
  // Any input of the hands leaves a notice (and does nothing else). By itself it ends at until_ms, but what Home told stays: it may be the only message of a refusal.
  if (m.kind === "notice") {
    if (input.type !== "tick") return home(state, m.i ?? state.sec);
    if (now_ms < m.until_ms || m.calm) return out(state);
    return m.i === undefined ? home(state) : to(state, { ...m, calm: true });
  }
  // The undo window is checked now, not only on a tick: after 10 s any input just leaves the Result (a hold does not undo).
  if (m.kind === "result" && m.result !== "refused" && input.type !== "tick" && now_ms >= m.until_ms) return home(state);
  if (input.type === "tick") {
    if (m.kind === "home") return noHand(state, now_ms, QUIET_MS) ? tell(state, m.i, now_ms) : out(state);
    // Left for a minute with something untold: Home, where the next tick tells it.
    if (leftAlone(state, now_ms) && state.done.some((d) => needsLook(d) && !d.told)) return home(state);
    if (m.kind !== "result" && m.kind !== "held") return out(state);
    // A refused Result stays until a hand touches the knob, too.
    if (m.kind === "result" && now_ms >= m.until_ms) return m.result !== "refused" ? home(state) : m.calm ? out(state) : to(state, { ...m, calm: true });
    return m.arm && now_ms >= m.arm ? to(state, { ...m, arm: null }) : out(state);
  }
  if (input.type === "swipe") return swipe(state, input.dir);
  if (input.type === "button") return button(state, input.id, now_ms);

  // The result screen: hold undoes, any turn, press or tap leaves.
  if (m.kind === "result") {
    if (input.type === "hold") {
      if (m.result !== "refused") return undoSeq(state, m.entrySeq);
      // The hold was meant to undo. A refused entry is still on the knob, so its own screen opens: there a hold removes it.
      return state.done.some((d) => d.seq === m.entrySeq && d.status === "held" && !d.undone) ? to(state, { kind: "held", seq: m.entrySeq }) : home(state);
    }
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
    if (input.type === "press") return undoFromLast(state, m.seq);
    return input.type === "turn" || input.type === "hold" ? backToLast(state) : out(state);
  }

  // The held screen: hold removes; a press or a turn goes back. A press never removes, because this may be the only copy of the entry.
  if (m.kind === "held") {
    if (input.type === "hold") return undoFromLast(state, m.seq);
    return input.type === "press" || input.type === "turn" ? backToLast(state) : out(state);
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
    if (m.kind === "last") return openRow(state, lastRows(state)[pos], now_ms);
    return out(state);
  }

  if (input.type === "press") {
    if (m.kind === "home") return pressItem(state, items[i], null, now_ms, false);
    if (m.kind === "list") return pressItem(state, items[i], m.path, now_ms, false);
    if (m.kind === "offset") return offsetGone(state, m) ? offsetBack(state, m) : store(state, m.pending, state.menu.offsets[i] ?? 0, now_ms);
    if (m.kind === "last") return openRow(state, lastRows(state)[i], now_ms);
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

/** `held`: a row of Last that needs a look (drawn in amber). */
export type ScreenItem = { index: number; text: string; selected: boolean; held?: true };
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
  /** The big line of Confirm, Result, CancelConfirm, the held screen and a notice with a body (some of them have line breaks). */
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
    return all.slice(start, start + WINDOW).map((item, k) => ({ index: start + k, text: item.text, selected: start + k === sel, ...(item.held ? { held: true as const } : {}) }));
  };
  const base = { header, items: [] as ScreenItem[], selected: 0, buttons: [] as ScreenButton[], ring: null as Screen["ring"] };
  switch (m.kind) {
    case "home": case "list": {
      const all = itemsOf(state) ?? [];
      const node = all[m.i]?.node;
      const hint = state.noCase && m.kind === "home" ? "waiting for the OR Box" : state.menu.signed && m.kind === "home" ? "entries are refused" : !node ? "press: back" : node.kind === "entry" ? "press: open · hold: time" : node.kind === "adjust" ? "press: set amount" : "press: open";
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
    case "result": {
      // A refused entry stays on the knob: the words come from its row, so they are the newest. A refused Result without such a row (the host set it) shows its own line.
      const held = m.result === "refused" ? state.done.find((d) => d.seq === m.entrySeq && d.status === "held" && !d.undone) : undefined;
      if (held) { const words = noticeOf(held, state); return { ...base, title: words.text, hint: "press: leave", value: words.body, ring: m.calm ? null : "red" }; }
      return { ...base, title: m.result === "saved" ? "Saved" : m.result === "queued" ? "Queued" : "Not sent", hint: m.result === "refused" ? "press: leave" : "hold: undo", value: m.result === "refused" ? m.line : `${m.line} at ${m.clock}`, buttons: m.result === "refused" ? [] : [{ id: "undo", label: m.arm ? "Undo — sure?" : "Undo" }], ring: m.result === "saved" ? "green" : m.result === "queued" ? "amber" : m.calm ? null : "red" };
    }
    case "last": {
      const all = itemsOf(state) ?? [];
      const row = lastRows(state)[m.i];
      const hint = row?.status === "held" ? "not sent · press: open" : row?.stands !== undefined ? "not undone · press: open" : row?.status === "queued" ? "waiting · press: choose" : "press: choose · hold: leave";
      return { ...base, title: `Last entries${lookText(state)}`, items: all.length ? windowOf(all, m.i) : [{ index: 0, text: "None yet", selected: true }], selected: m.i, hint };
    }
    case "cancel": { const d = state.done.find((x) => x.seq === m.seq); return { ...base, title: "Cancel this entry?", hint: "press: cancel entry", value: d ? `${d.clock} ${d.line}` : "", buttons: [{ id: "cancel", label: "Cancel entry" }, { id: "keep", label: "Back" }] }; }
    case "held": {
      const d = state.done.find((x) => x.seq === m.seq);
      const value = d ? `${d.clock} ${d.line}\nReason: ${reasonOf(d.error)}${d.label ? `\nCase: ${d.label}` : ""}` : "";
      return { ...base, title: "Not sent", hint: "press: back · hold: remove", value, buttons: [{ id: "undo", label: m.arm ? "Remove, sure?" : "Remove" }, { id: "keep", label: "Back" }] };
    }
    case "notice": return m.body === undefined ? { ...base, title: m.text, hint: "", ring: "amber" } : { ...base, title: m.text, hint: "press: leave", value: m.body, ring: m.calm ? null : "red" };
  }
}
