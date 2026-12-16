// Types of dist/vendor/app-model.js, built by scripts/bundle-model.mjs from the app's src/lib/anaes-record/model.ts.
/** The app's own entry cleaning: returns the entry as the record route would store it (without id, made_at and by), or throws a RecordError with one plain line. */
export function cleanEntry(raw: unknown): Record<string, unknown> & { t: string; group: string; entry: string };
export class RecordError extends Error { readonly status: number; }
