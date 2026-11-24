import type { NoteAgentState, BeatSheet } from "@/lib/note-agent";
import type { NoteLineEx } from "./extras";
import type { WorkingNote } from "@/lib/op-note/working";
import { V2_SECTIONS, sectionOf, slotForSection, type V2Key } from "@/lib/op-note/sections";
import type { HistoryAnswer } from "@/lib/case-history/ask";
import { isAcknowledgement, isFiller, keepUnplaced } from "./extras";
import { MISSING_ASK, QUESTION_SECTIONS, SORT_SYSTEM, TEAM_ROLES, bareFigureCorrection, clausesFor, commandOf, isBareNone, isQuestionOnly, parseSort, plain, sortPrompt, type Command, type Fact } from "./sort";
import { wordsToDigits } from "./numwords";
import { parseEblMl } from "@/lib/risk";
import { applyUndo, diffUndo, pickFigure, placeFacts, pushUndo, readOrder, resolvePick, undoWords, type CaseFigure, type PickReply, type Undo } from "./place";
import { unresolvedConflicts } from "@/lib/note-agent";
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
  /** False when the model route is off (the words then go to Not placed with no remark about speed). */
  modelOn?: boolean;
  /** The Case history answer pipeline over numbered sources. */
  answerFrom: (question: string, sources: { n: number; text: string }[]) => Promise<HistoryAnswer>;
  /** The case record's facts the note draws on (hospital OT note fields, PAC, booking, interventions, room clock), one sentence each; empty when the record cannot be read. */
  records?: () => Promise<string[]>;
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
/** The stored lines of a section with their ids (the lines a correction can name). */
const idLines = (working: WorkingNote, key: V2Key) => working.sections.find((section) => section.key === key)?.lines.filter((line) => !line.notRecorded && line.id && line.origin !== "case").map((line) => ({ id: line.id as string, text: line.text })) ?? [];
/** The ids of the lines this session placed, newest last. */
const placedIds = (stack: Undo[] | undefined) => (stack ?? []).flatMap((entry) => entry.added);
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

type Answer = { say: string; answer?: { text: string; cites: string[] }; failed?: boolean };

const MARK_NAME: Record<string, string> = { "SURGEON": "Surgeon note", "OT NOTE": "Hospital OT note", "HEARD": "Heard in the room", "RECORD": "Record", "PAC": "PAC", "BOOKING": "Booking", "ROOM CLOCK": "Room clock", "MONITOR": "Monitor", "FILM": "Film" };

/**
 * A question that names exactly one section the note holds lines for (blood loss, drain, antibiotic, ...): answered by code, from that section's lines with their sources. No model call.
 * A question about the team is answered only when the section holds a line with the role asked (who operated, assisted, was the anaesthetist). A question naming two things, or one
 * the lines do not answer, goes to the model: null.
 */
export function sectionAnswer(working: WorkingNote | null, question: string): Answer | null {
  if (!working) return null;
  const said = ` ${plain(question)} `;
  const keys = [...new Set(QUESTION_SECTIONS.filter(([pattern]) => pattern.test(said)).map(([, key]) => key))];
  if (keys.length !== 1) return null;
  const key = keys[0];
  const section = working.sections.find((item) => item.key === key);
  // An open pick is the answer to a blood-loss question: the figures are named with their sources and the surgeon is asked which is right (W5).
  if (key === "blood" && section?.pick && section.pick.options.length >= 2) {
    const seen = new Set<string>();
    const parts = section.pick.options.flatMap((option) => { const figure = parseEblMl(option.text) === null ? option.text : pickFigure({ text: option.text, value: `${parseEblMl(option.text)} mL`, source: option.source === "surgeon" ? "surgeon" : undefined }); const name = option.source === "surgeon" ? "surgeon" : option.mark === "RECORD" ? "record" : option.mark === "PAC" ? "PAC" : option.source === "heard" ? "room" : option.source === "monitor" ? "monitor" : option.source === "film" ? "film" : "hospital note"; const part = `${figure} (${name})`; if (seen.has(part)) return []; seen.add(part); return [part]; });
    const count = ["zero", "one", "two", "three", "four", "five", "six"][parts.length] ?? String(parts.length);
    const say = `${count.replace(/^./, (c) => c.toUpperCase())} figures are open: ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}. Which is right?`;
    return { say, answer: { text: say, cites: [titleOf(key)] } };
  }
  let lines = section?.lines.filter((line) => !line.notRecorded) ?? [];
  if (!section || !lines.length) return null;
  if (key === "team") {
    const roles = TEAM_ROLES.filter(([ask]) => ask.test(said));
    if (roles.length !== 1) return null;
    lines = lines.filter((line) => roles[0][1].test(line.text));
    if (!lines.length) return null;
  }
  const say = `${section.title}: ${lines.map((line) => `${line.text.replace(/[.\s]+$/, "")}${MARK_NAME[line.source] ? ` (${MARK_NAME[line.source]})` : ""}`).join("; ")}.`;
  return { say, answer: { text: say, cites: [titleOf(key)] } };
}

/** A question answered from the note's lines and the case record the note draws on. The "not found" reply is said only when both were searched. */
async function answer(deps: Deps, working: WorkingNote | null, question: string): Promise<Answer> {
  const byCode = sectionAnswer(working, question);
  if (byCode) return byCode;
  const lines = (working?.sections ?? []).flatMap((section) => realLines(working!, section.key as V2Key).map((line) => ({ title: section.title, text: `${section.title}: ${line}` })));
  const record = deps.records ? await deps.records().catch(() => []) : [];
  const sources = [...lines.map((line) => line.text), ...record.map((line) => `Record: ${line}`)].map((line, index) => ({ n: index + 1, text: line }));
  const ask = () => deps.answerFrom(`${question} (Answer from the note's own lines when they hold it; use the lines marked Record only when the note does not.)`, sources);
  // One more try when the first gave no verdict and the reply's time budget still allows it (the route makes no call once under a second is left).
  let verdict: HistoryAnswer = sources.length ? await ask() : ({ status: "none" } as HistoryAnswer);
  if (verdict.status !== "answer" && verdict.status !== "none") verdict = await ask();
  if (verdict.status === "answer") {
    const cites = [...new Set(verdict.sources.map((n) => sources[n - 1]?.text.split(":")[0]).filter((item): item is string => Boolean(item)))];
    const say = verdict.answer.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "").trim();
    return { say, answer: { text: say, cites } };
  }
  if (verdict.status === "none") return { say: record.length || !deps.records ? "I could not find that in the note or the record." : "I could not find that in the note." };
  return { say: "I could not answer that just now.", failed: true };
}

/** Who a figure of a pick comes from, in the words of the line's real source (a record figure is "the record", not "the hospital note"). */
const sourceName = (line: { source?: string; mark?: string }): string =>
  line.source === "surgeon" ? "the surgeon" : line.mark === "RECORD" ? "the record" : line.mark === "PAC" ? "the PAC" : line.source === "heard" ? "the room" : line.source === "monitor" ? "the monitor" : line.source === "film" ? "the film" : "the hospital note";
const sourceSays = (line: { source?: string; mark?: string }): string => { const name = sourceName(line); return `${name.replace(/^./, (c) => c.toUpperCase())} says`; };

/** Figures wait for a pick: the agent lists every one once and asks which is right. */
export function pickWords(state: NoteAgentState): string | null {
  const open = unresolvedConflicts(state).find((entry) => entry.slot === "blood_loss");
  if (!open) return null;
  const figures = readOrder(open.options).map((option) => pickFigure(option.line));
  const other = open.options.find((option) => option.line.source !== "surgeon");
  if (other && open.options.length === 2) return `${sourceSays(other.line)} ${pickFigure(other.line)}. Which is right?`;
  const count = ["zero", "one", "two", "three", "four", "five", "six"][figures.length] ?? String(figures.length);
  const list = figures.length > 1 ? `${figures.slice(0, -1).join(", ")} and ${figures.at(-1)}` : figures[0];
  return `There are ${count} figures: ${list}. Which is right?`;
}

export async function agentReply(deps: Deps): Promise<Result> {
  const { sheet } = deps;
  // Numbers said in words are read as digits before anything else looks at the utterance (Y1); Not placed keeps the surgeon's own words.
  const raw = deps.text;
  const text = wordsToDigits(raw, { pairs: unresolvedConflicts(deps.state).length > 0 });
  const base = deps.state;
  let state = base;
  let extra = deps.extra;
  const nothing = (kind: Result["kind"], say: string | null = null): Result => ({ kind, state, extra, say, changed: false, write: false });

  // a. Filler or a stall (and a bare yes or no that answers no question): nothing changes, nothing is stored; a waiting question keeps waiting.
  //    A bare "none" to a waiting missing-item question about a section that allows none is its answer, not filler.
  const waiting = pendingKey(state);
  const allowsNone = Boolean(waiting && V2_SECTIONS.find((section) => section.key === waiting)?.noneAllowed);
  const bareNone = Boolean(waiting && allowsNone && isBareNone(text));
  if (!bareNone && (isFiller(text) || isAcknowledgement(text)) && !(waiting && isBareNone(text))) return nothing("filler");
  if (waiting && !allowsNone && isBareNone(text)) return nothing("filler", `${titleOf(waiting)}: please say what it was, or say skip.`);
  if (waiting && /^(?:skip|skip it|skip this|next|pass|leave it)$/.test(plain(text))) {
    extra = { ...extra, passed: [...new Set([...(extra.passed ?? []), waiting])] };
    const working = await deps.working(state);
    const next = askNext(sheet, state, extra, working);
    state = next.state;
    return { kind: "command", state, extra, say: next.say ?? "Nothing more is missing.", changed: false, write: true };
  }

  // A blood-loss pick is open and the reply names one figure ("300", "mine", "the hospital's"): by code, no model.
  const picked: PickReply | null = resolvePick(sheet, state, text);
  if (picked?.repeat) return { kind: "command", state, extra, say: join("That is not one of the figures.", pickWords(state)), changed: false, write: false };
  if (picked && !picked.add) {
    // Settling a pick is an undo entry: "undo" reopens it.
    const settledEntry = diffUndo(state, picked.state);
    return { kind: "command", state: picked.state, extra: settledEntry ? { ...extra, undo: pushUndo(extra.undo, settledEntry) } : extra, say: picked.say, changed: true, write: true };
  }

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

  // A question asked on its own: answered, never filed. When no answer can be had in time, the words are kept under Not placed (nothing said leaves no trace).
  const asked_ = (verdict: Answer): Result => {
    if (!verdict.failed) return { kind: "question", state, extra, say: verdict.say, changed: false, write: false, ...(verdict.answer ? { answer: verdict.answer } : {}) };
    const kept = keepUnplaced(state, raw);
    const entry = diffUndo(base, kept);
    return { kind: "unplaced", state: kept, extra: entry ? { ...extra, undo: pushUndo(extra.undo, entry) } : extra, say: "I could not answer that just now. Kept under Not placed.", changed: entry !== null, write: true, why: "no answer", speak: true };
  };

  // c. One model call for everything else.
  const asked = waiting;
  let facts: Fact[] = [];
  let kept: string | null = null;
  let kind: "question" | "dictation" | "other" = "other";
  let rejected: string[] = [];
  let why: string | undefined;
  let question: string | undefined;
  const recent = placedIds(extra.undo);
  const bare = bareFigureCorrection(text);
  const lastBlood = bare ? (state.lines as NoteLineEx[]).find((line) => line.slot === "blood_loss" && line.id && recent.at(-1) === line.id) : undefined;
  if (picked?.add) {
    // A new figure while a pick is open: it becomes another option, by code, and the agent asks again with the full list.
    kind = "dictation";
    facts = [{ text: picked.add, section: "blood", mode: "add" }];
  } else if (asked && bareNone) {
    // A bare "none" to "Specimens are not recorded. Was any tissue sent?" is the answer; no model is needed.
    kind = "dictation";
    facts = [{ text: "None.", section: asked, mode: "add" }];
  } else if (bare && lastBlood) {
    // "Actually 400." right after a blood-loss figure: a figure in the unit of the line it corrects, by code.
    kind = "dictation";
    const unit = bare.unit ? (/^l|^lit/.test(bare.unit) ? "litres" : "mL") : null;
    facts = [{ text: unit ? `Blood loss ${bare.n} ${unit}.` : `${bare.n}.`, section: "blood", mode: "replace", corrects: lastBlood.id }];
  } else {
    const working = await deps.working(state);
    // A line that is only a question skips the sort: it is answered at once (from the note's lines when it names a section, else by the model with what is left of the reply's time).
    // A question the note's own lines answer needs no model (Z11); any other needs it.
    if (!asked && isQuestionOnly(text)) {
      const byCode = sectionAnswer(working, text);
      if (byCode) return asked_(byCode);
      if (deps.modelOn !== false) return asked_(await answer(deps, working, text));
    }
    const lines: Partial<Record<V2Key, { id: string; text: string }[]>> = {};
    for (const section of working?.sections ?? []) lines[section.key as V2Key] = idLines(working!, section.key as V2Key);
    const prompt = sortPrompt(text, lines, asked, pickWords(state));
    const raw = await deps.model(SORT_SYSTEM, prompt);
    let sorted = raw ? parseSort(raw, text) : null;
    // The model left a number out of its facts: one more try, told which numbers; the better of the two answers is used (only while the first try left time).
    if (sorted?.kind === "dictation" && sorted.missing?.length) {
      const again = await deps.model(SORT_SYSTEM, `${prompt}\nYour last answer left out: ${sorted.missing.join(", ")}. Keep every number in the facts.`);
      const second = again ? parseSort(again, text) : null;
      if (second?.kind === "dictation" && (second.missing?.length ?? 0) < sorted.missing.length) sorted = second;
    }
    // A question asked on its own, or with no fact beside it: answered from the note and the record, never filed.
    if (sorted?.kind === "question" || (sorted?.kind === "dictation" && !sorted.facts.length && sorted.question)) {
      return asked_(await answer(deps, working, text));
    }
    if (sorted?.kind === "dictation" && sorted.facts.length) {
      kind = "dictation";
      facts = sorted.facts;
      rejected = sorted.rejected;
      question = sorted.question;
      if (rejected.length) why = `${rejected.length} fact(s) refused: ${sorted.missing?.length ? "number left out" : "words not said"}`;
    } else {
      kind = "other";
      why = !sorted ? (raw ? "unreadable verdict" : "no verdict") : sorted.kind === "dictation" ? `no valid fact (${sorted.rejected.length} refused)` : "model said other";
    }
  }

  let ids: string[] = [];
  let sections: V2Key[] = [];
  let say: string | null = null;
  let answered: { text: string; cites: string[] } | undefined;
  let tooBig = false;
  let noUnit = false;
  if (kind === "dictation") {
    // A blood figure the case holds that the store does not (the hospital OT note's, the room's) is another source for a figure dictated now (Y4).
    let caseFigure: CaseFigure | null = null;
    if (facts.some((fact) => fact.section === "blood")) {
      const held = (await deps.working(state))?.sections.find((section) => section.key === "blood")?.lines.find((line) => line.origin === "case" && !line.notRecorded && /blood loss|ebl/i.test(line.text) && parseEblMl(line.text) !== null);
      const ml = held ? parseEblMl(held.text) : null;
      if (held && ml !== null) caseFigure = { text: `${held.text.replace(/[.\s]+$/, "")}.`, ml, source: held.source === "HEARD" ? "heard" : held.source === "MONITOR" ? "monitor" : "ot_note", ...(held.source === "RECORD" || held.source === "PAC" ? { mark: held.source } : {}) };
    }
    const placed = placeFacts(sheet, state, facts, text, recent, caseFigure, asked === "blood" || pickWords(state) !== null);
    state = placed.state;
    ids = placed.ids;
    sections = placed.sections;
    const left = [...rejected, ...placed.skipped.map((fact) => fact.text)];
    if (left.length) { kept = clausesFor(text, left); state = keepUnplaced(state, kept); }
    tooBig = Boolean(placed.tooBig);
    noUnit = Boolean(placed.noUnit);
    if (!sections.length) kind = "other";
    else {
      // What the reply says follows what happened: a new line is "Placed", a replace is named, a switched figure says so, and a line the note already held is not "placed" again (W1, W2).
      const clip = (value: string) => { const text = value.replace(/[\s.]+$/, ""); return text.length > 70 ? `${text.slice(0, 67)}...` : text; };
      const parts = [
        placed.added.length ? `Placed in ${placed.added.map(titleOf).join(", ")}.` : "",
        ...placed.replaced.map((item) => `Replaced '${clip(item.old)}' with '${clip(item.now)}' in ${titleOf(item.section)}.`),
        placed.switched ? `Changed blood loss to ${placed.switched.to} (was ${placed.switched.from}).` : "",
        placed.settled && !placed.switched ? `Using ${placed.settled}.` : "",
      ].filter(Boolean);
      say = `${parts.length ? parts.join(" ") : `${sections.map(titleOf).join(", ")}: the note already holds that.`}${left.length ? " The rest is kept under Not placed." : ""}${tooBig ? " Please say the blood loss again." : ""}${noUnit ? " Please say the blood loss with its unit." : ""}`;
      // A question inside the dictation is answered in the same reply; when it cannot be, its words are kept under Not placed.
      if (question) {
        const verdict = await answer(deps, await deps.working(state), question);
        if (verdict.failed) { state = keepUnplaced(state, question); say = join(say, "The question is kept under Not placed."); }
        else { say = join(say, verdict.say); answered = verdict.answer; }
      }
      const two = pickWords(state);
      if (two) say = join(say, two);
    }
  }
  if (kind === "other") {
    // Words kept whole: when the dictation was sorted and all of it went to Not placed already (a figure too big), they are not kept twice.
    if (!tooBig && !noUnit) state = keepUnplaced(state, raw);
    say = tooBig ? "Kept under Not placed. Please say the blood loss again." : noUnit ? "Kept under Not placed. Please say the blood loss with its unit." : why === "no verdict" && deps.modelOn !== false ? "The assistant is slow. Kept under Not placed." : "Kept under Not placed.";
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
  return { kind: kind === "dictation" ? "dictation" : "unplaced", state, extra, say, changed, write: true, speak: !(kind === "dictation" && !asked && !answered), ...(answered ? { answer: answered } : {}), ...(why ? { why } : {}), ...(sections.length ? { placed: { ids, sections } } : {}), ...(missing ? { missing } : {}) };
}
