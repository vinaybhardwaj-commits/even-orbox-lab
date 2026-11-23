import type { NoteAgentState, BeatSheet } from "@/lib/note-agent";
import type { WorkingNote } from "@/lib/op-note/working";
import { V2_SECTIONS, sectionOf, slotForSection, type V2Key } from "@/lib/op-note/sections";
import type { HistoryAnswer } from "@/lib/case-history/ask";
import { isAcknowledgement, isFiller, keepUnplaced } from "./extras";
import { MISSING_ASK, SORT_SYSTEM, clausesFor, commandOf, isBareNone, parseSort, sortPrompt, type Command, type Fact } from "./sort";
import { applyUndo, diffUndo, placeFacts, pushUndo, undoWords } from "./place";
import type { SessionExtra } from "./session";

// What the agent does with one utterance of the surgeon (P3, spec 5), in this order: filler, a command (code), then one model call: a question is answered from the note, a dictation is placed, anything
// else (and any failure of the model) is kept whole under Not placed. Pure of storage and of the model route: the route gives both in `Deps`.

export type Deps = {
  sheet: BeatSheet;
  /** This session's view of the note (its waiting question, if any). */
  state: NoteAgentState;
  extra: SessionExtra;
  text: string;
  /** The working note for a state of the note (null when the pack cannot be read). */
  working: (state: NoteAgentState) => Promise<WorkingNote | null>;
  /** One model call: the raw text, or null when there is no verdict (no route, slow, refused). */
  model: (system: string, prompt: string) => Promise<string | null>;
  /** The Case history answer pipeline over numbered sources. */
  answerFrom: (question: string, sources: { n: number; text: string }[]) => Promise<HistoryAnswer>;
};

export type Result = {
  kind: "filler" | "command" | "question" | "dictation" | "unplaced";
  command?: Command["cmd"];
  state: NoteAgentState;
  extra: SessionExtra;
  say: string | null;
  /** True when the note's lines or its Not placed list changed. */
  changed: boolean;
  /** True when the route has to write the state and the session's extra (a waiting question moved, a change was made). */
  write: boolean;
  /** The route signs the note (the command "sign" with nothing blocking). */
  sign?: boolean;
  answer?: { text: string; cites: string[] };
  placed?: { ids: string[]; sections: V2Key[] };
  /** Why words were kept under Not placed (a short code, no words of the note): "no verdict", "model said other", "no valid fact", or "n facts refused". */
  why?: string;
  /** False for a plain confirmation ("Placed in Drains."): shown, not spoken. */
  speak?: boolean;
  /** The required sections still empty when the missing pass spoke. */
  missing?: V2Key[];
};

const titleOf = (key: V2Key) => V2_SECTIONS.find((section) => section.key === key)?.title ?? key;
const realLines = (working: WorkingNote, key: V2Key) => working.sections.find((section) => section.key === key)?.lines.filter((line) => !line.notRecorded).map((line) => line.text) ?? [];
/** The required sections that are empty or lack a required part, and have no pick waiting. */
export const requiredMissing = (working: WorkingNote): V2Key[] => working.sections.filter((section) => section.required && !section.pick && (section.empty || section.gap)).map((section) => section.key as V2Key);

const pendingKey = (state: NoteAgentState): V2Key | null => (state.pendingQuestionSlot ? sectionOf(state.pendingQuestionSlot) : null);

/** The next question of the missing-items pass, or the end of it. */
function askNext(sheet: BeatSheet, state: NoteAgentState, extra: SessionExtra, working: WorkingNote | null): { state: NoteAgentState; say: string | null } {
  const next = working ? requiredMissing(working).find((key) => !(extra.passed ?? []).includes(key)) : undefined;
  const slot = next ? slotForSection(sheet, next) : null;
  if (!next || !slot) return { state: { ...state, pendingQuestionSlot: null, askedTimes: undefined }, say: null };
  return { state: { ...state, pendingQuestionSlot: slot, askedTimes: 1 }, say: MISSING_ASK[next] ?? `${titleOf(next)} is not recorded.` };
}

const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" ");

export async function agentReply(deps: Deps): Promise<Result> {
  const { sheet, text } = deps;
  const base = deps.state;
  let state = base;
  let extra = deps.extra;
  const nothing = (kind: Result["kind"], say: string | null = null): Result => ({ kind, state, extra, say, changed: false, write: false });

  // a. Filler or a stall (and a bare yes or no that answers no question): nothing changes, nothing is stored; a waiting question keeps waiting.
  //    A bare "none" to a waiting missing-item question about a section that allows none is its answer, not filler.
  const waiting = pendingKey(state);
  const bareNone = Boolean(waiting && V2_SECTIONS.find((section) => section.key === waiting)?.noneAllowed && isBareNone(text));
  if (!bareNone && (isFiller(text) || isAcknowledgement(text))) return nothing("filler");

  // b. A command, by code.
  const command = commandOf(text);
  if (command) {
    const done = (say: string | null, over: Partial<Result> = {}): Result => ({ kind: "command", command: command.cmd, state, extra, say, changed: false, write: false, ...over });
    if (command.cmd === "stop") {
      const had = Boolean(state.pendingQuestionSlot) || (extra.passed?.length ?? 0) > 0;
      state = { ...state, pendingQuestionSlot: null, askedTimes: undefined };
      extra = { ...extra, passed: [] };
      return done(null, { write: had });
    }
    if (command.cmd === "undo") {
      const stack = extra.undo ?? [];
      const last = stack.at(-1);
      if (!last) return done("Nothing to undo.");
      const say = undoWords(last, state);
      state = applyUndo(sheet, state, last);
      extra = { ...extra, undo: stack.slice(0, -1) };
      return done(say, { changed: true, write: true });
    }
    const working = await deps.working(state);
    if (!working) return done("The note could not be read just now.");
    if (command.cmd === "read_note") {
      const all = working.sections.filter((section) => section.key !== "signature").flatMap((section) => { const lines = realLines(working, section.key as V2Key); return lines.length ? [`${section.title}: ${lines.join(" ")}`] : []; });
      return done(all.length ? all.join(" ").slice(0, 2500) : "The note has no lines yet.");
    }
    if (command.cmd === "read") {
      const said = command.sections.map((key) => { const lines = realLines(working, key); return lines.length ? `${titleOf(key)}: ${lines.join(" ")}` : `${titleOf(key)}: not recorded.`; });
      return done(said.join(" ").slice(0, 2500));
    }
    const missing = requiredMissing(working);
    if (command.cmd === "missing" || command.cmd === "sign") {
      if (command.cmd === "sign" && working.canSign) return done("Signing.", { sign: true });
      extra = { ...extra, passed: [] };
      const asked = askNext(sheet, state, extra, working);
      state = asked.state;
      const list = missing.length ? `Still empty: ${missing.map(titleOf).join(", ")}.` : null;
      // Sign says why it is blocked in the words of the Sign button; "what's missing" lists the required sections still empty. Both go on to ask the first of them.
      const say = command.cmd === "sign" ? join(working.blocked, asked.say) : list ? join(list, asked.say) : join("Nothing required is missing.", working.blocked);
      return done(say, { write: true, missing });
    }
  }

  // c. One model call for everything else.
  const asked = waiting;
  let facts: Fact[] = [];
  let kept: string | null = null;
  let kind: "question" | "dictation" | "other" = "other";
  let rejected: string[] = [];
  let why: string | undefined;
  if (asked && bareNone) {
    // A bare "none" to "Specimens are not recorded. Was any tissue sent?" is the answer; no model is needed.
    kind = "dictation";
    facts = [{ text: "None.", section: asked, mode: "add" }];
  } else {
    const working = await deps.working(state);
    const lines: Partial<Record<V2Key, string[]>> = {};
    for (const section of working?.sections ?? []) lines[section.key as V2Key] = realLines(working!, section.key as V2Key);
    const prompt = sortPrompt(text, lines, asked);
    const raw = await deps.model(SORT_SYSTEM, prompt);
    let sorted = raw ? parseSort(raw, text) : null;
    // The model left a number out of its facts: one more try, told which numbers; the better of the two answers is used.
    if (sorted?.kind === "dictation" && sorted.missing?.length) {
      const again = await deps.model(SORT_SYSTEM, `${prompt}\nYour last answer left out: ${sorted.missing.join(", ")}. Keep every number in the facts.`);
      const second = again ? parseSort(again, text) : null;
      if (second?.kind === "dictation" && (second.missing?.length ?? 0) < sorted.missing.length) sorted = second;
    }
    if (sorted?.kind === "question") {
      const sources = (working?.sections ?? []).flatMap((section) => realLines(working!, section.key as V2Key).map((line) => `${section.title}: ${line}`)).map((line, index) => ({ n: index + 1, text: line }));
      const verdict = sources.length ? await deps.answerFrom(text, sources) : ({ status: "none" } as HistoryAnswer);
      const cites = verdict.status === "answer" ? [...new Set(verdict.sources.map((n) => sources[n - 1]?.text.split(":")[0]).filter((item): item is string => Boolean(item)))] : [];
      const say = verdict.status === "answer" ? verdict.answer.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "").trim() : verdict.status === "none" ? "That is not in the note or the record." : "I could not answer that just now.";
      return { kind: "question", state, extra, say, changed: false, write: false, ...(verdict.status === "answer" ? { answer: { text: say, cites } } : {}) };
    }
    if (sorted?.kind === "dictation" && sorted.facts.length) {
      kind = "dictation";
      facts = sorted.facts;
      rejected = sorted.rejected;
      if (rejected.length) why = `${rejected.length} fact(s) refused: ${sorted.missing?.length ? "number left out" : "words not said"}`;
    } else {
      kind = "other";
      why = !sorted ? (raw ? "unreadable verdict" : "no verdict") : sorted.kind === "dictation" ? `no valid fact (${sorted.rejected.length} refused)` : "model said other";
    }
  }

  let ids: string[] = [];
  let sections: V2Key[] = [];
  let say: string | null = null;
  if (kind === "dictation") {
    const placed = placeFacts(sheet, state, facts, text);
    state = placed.state;
    ids = placed.ids;
    sections = placed.sections;
    const left = [...rejected, ...placed.skipped.map((fact) => fact.text)];
    if (left.length) { kept = clausesFor(text, left); state = keepUnplaced(state, kept); }
    if (!sections.length) kind = "other";
    else say = `Placed in ${sections.map(titleOf).join(", ")}.${left.length ? " The rest is kept under Not placed." : ""}`;
  }
  if (kind === "other") {
    state = keepUnplaced(state, text);
    say = "Kept under Not placed.";
  }

  const entry = diffUndo(base, state);
  const changed = entry !== null;
  if (changed) extra = { ...extra, undo: pushUndo(extra.undo, entry) };

  // The missing-items pass: the reply was for the section asked; the next required section still empty is asked, and a section the reply did not fill stays empty.
  let missing: V2Key[] | undefined;
  if (asked) {
    extra = { ...extra, passed: [...new Set([...(extra.passed ?? []), asked])] };
    const working = await deps.working(state);
    const next = askNext(sheet, state, extra, working);
    state = next.state;
    say = join(say, next.say ?? (working && requiredMissing(working).length === 0 ? "Everything required is filled." : null));
    missing = working ? requiredMissing(working) : undefined;
  }
  return { kind: kind === "dictation" ? "dictation" : "unplaced", state, extra, say, changed, write: true, speak: !(kind === "dictation" && !asked), ...(why ? { why } : {}), ...(sections.length ? { placed: { ids, sections } } : {}), ...(missing ? { missing } : {}) };
}
