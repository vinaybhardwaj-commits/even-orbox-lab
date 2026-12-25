// Types of dist/vendor/app-model.js, built by scripts/bundle-model.mjs from the app's src/lib/anaes-record/model.ts and src/lib/knob/late-rule.ts.
/** The app's own entry cleaning: returns the entry as the record route would store it (without id, made_at and by), or throws a RecordError with one plain line. */
export function cleanEntry(raw: unknown): Record<string, unknown> & { t: string; group: string; entry: string };
export class RecordError extends Error { readonly status: number; }
/** The app's rule for late knob entries (late-rule.ts). Only the stand-in app of the tests uses it: the gateway leaves the decision to the app. */
export type Change = { ot: string; old: unknown; new: unknown; at: number };
export function wasActive(steps: (Change | null)[], caseId: string, activeNow: boolean, earliestMs: number, latestMs: number, nowMs: number): boolean;
export function thingOf(from: string, item: unknown): string;
