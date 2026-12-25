// The rule for a knob entry that may be late, as pure code with no I/O: was its case the active case of the OT at the press? active.ts feeds it from the history file, the record route asks it,
// and the tests of knob-gateway run this same file in their stand-in app (knob-gateway/scripts/bundle-model.mjs).
// It is a patient-safety rule: when in doubt the answer is false, so the entry stays on the knob and never reaches another patient's record.

/** How far the clock of a press may differ from the clock of the history, next to a time with no active case. */
export const MADE_SLACK_MS = 15000;
/** The same next to a time when ANOTHER case was active. It is short, because a press there may belong to the other patient. */
export const SWITCH_SLACK_MS = 3000;

/** One change of the active case of an OT. */
export type Change = { ot: string; old: unknown; new: unknown; at: number };
/** A history line, or null when it cannot be read: not JSON, not an object, another `ev`, no OT, or `at` not a date. */
export function changeOf(text: string): Change | null {
  let line: Record<string, unknown> | null;
  try { line = JSON.parse(text) as Record<string, unknown> | null; } catch { return null; }
  if (!line || typeof line !== "object" || Array.isArray(line) || line.ev !== "active-set" || typeof line.ot !== "string" || typeof line.at !== "string") return null;
  const at = Date.parse(line.at);
  return Number.isFinite(at) ? { ot: line.ot, old: line.old, new: line.new, at } : null;
}

/** The first moment that counts for a time of `caseId` that `steps[i]` opens: a little before its start, but not into the time of another case. */
function lowerBound(steps: (Change | null)[], i: number, caseId: string): number {
  const other = (x: unknown) => typeof x === "string" && x !== caseId;
  const start = steps[i]!.at;
  if (other(steps[i]!.old)) return start - SWITCH_SLACK_MS;
  for (let k = i - 1; k >= 0; k--) {
    const step = steps[k];
    if (!step || other(step.new)) return start - SWITCH_SLACK_MS; // cannot be read, or another case whose end was lost: it may have ended just now
    // Its end can lie after this start when the clock of the server was put back in between. That must not lock this case out.
    if (other(step.old)) return Math.max(start - MADE_SLACK_MS, Math.min(step.at, start) - SWITCH_SLACK_MS);
  }
  return start - MADE_SLACK_MS;
}
/** The last moment that counts for a time of `caseId` that `steps[j]` ends: a little after its end, but not into the time of another case. */
function upperBound(steps: (Change | null)[], j: number, caseId: string): number {
  const other = (x: unknown) => typeof x === "string" && x !== caseId;
  const end = steps[j]!.at;
  if (other(steps[j]!.new)) return end + SWITCH_SLACK_MS;
  for (let k = j + 1; k < steps.length; k++) {
    const step = steps[k];
    if (!step || other(step.old)) return end + SWITCH_SLACK_MS; // cannot be read, or another case whose start was lost: it may have started just then
    if (other(step.new)) return Math.min(end + MADE_SLACK_MS, step.at + SWITCH_SLACK_MS);
  }
  return end + MADE_SLACK_MS;
}

/**
 * Was `caseId` the active case at the press? The press happened at some moment from `earliestMs` to `latestMs` (both the same when it is known).
 * `steps`: the changes of this OT in order; null is a line that cannot be read, so it may have been one of them. `activeNow`: the case is the active case of the OT at `nowMs`.
 */
export function wasActive(steps: (Change | null)[], caseId: string, activeNow: boolean, earliestMs: number, latestMs: number, nowMs: number): boolean {
  if (!Number.isFinite(earliestMs) || !Number.isFinite(latestMs)) return false;
  for (let i = 0; i < steps.length - 1; i++) {
    const opens = steps[i], ends = steps[i + 1];
    // A closed time of the case: opened by one line, ended by the next one, which must name the case as the old one and may not be earlier. Anything else is dropped.
    if (!opens || opens.new !== caseId || !ends || ends.old !== caseId || ends.at < opens.at) continue;
    // The whole time in which the press may have happened must be inside.
    if (lowerBound(steps, i, caseId) <= earliestMs && latestMs <= upperBound(steps, i + 1, caseId)) return true;
  }
  // Everything below counts only for the case that is active now.
  if (!activeNow) return false;
  const last = steps.length - 1;
  const opening = steps[last];
  // A line from the future means that the clock of the server was put back. Such a line must not lock the case on the table out.
  if (opening && opening.new === caseId) return latestMs >= (opening.at > nowMs ? nowMs - MADE_SLACK_MS : lowerBound(steps, last, caseId));
  // Active, but no line opens its present time (the file or a line was lost, or the app stopped between the two writes): it became active after the last change that can be read.
  // A refusal here would lock the case on the table out until someone sets it again.
  const known = steps.findLast((step) => step !== null);
  return !known || latestMs >= Math.min(known.at, nowMs) - SWITCH_SLACK_MS;
}

/** What an entry of one press names. A press can hold a pair (neostigmine with glycopyrrolate): its entries share one `from` and name different things. The same thing twice under one `from` is a double entry. */
export function thingOf(from: string, item: unknown): string {
  const { group, entry, name } = (item && typeof item === "object" ? item : {}) as { group?: unknown; entry?: unknown; name?: unknown };
  return JSON.stringify([from, ...[group, entry, name].map((x) => String(x ?? "").trim().toLowerCase())]);
}
