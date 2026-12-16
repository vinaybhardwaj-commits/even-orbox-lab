// The pure parts of the OR Box tablet page: the device name, the entry number, the stepper over a menu node, and the request bodies.
// Every entry body comes from the knob menu (menu.ts), which builds it with the shared builders in lib/anaes-record/bodies.ts, so the tablet has no vocabulary of its own.

import { entryLine } from "@/lib/anaes-record/bodies";
import type { AdjustNode, EntryNode, KnobBody } from "@/lib/knob/types";

/** An OT as the app writes it (the same pattern as the server's). */
export const OT_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/;
/** The device name: [a-z0-9-], 1 to 16 characters; anything else is the default "tab1". */
export const deviceOf = (raw: unknown): string => (typeof raw === "string" && /^[a-z0-9-]{1,16}$/.test(raw) ? raw : "tab1");
export const fromOf = (device: string, seq: number) => `tab:${device}:${seq}`.slice(0, 60);

type Store = Pick<Storage, "getItem" | "setItem">;
/** The highest n among the `tab:<device>:<n>` entries of a record (cancelled or not), 0 when there is none. */
export function highestSeq(device: string, entries: readonly { from?: string }[]): number {
  let top = 0;
  for (const e of entries) {
    const m = /^tab:([a-z0-9-]{1,16}):(\d{1,16})$/i.exec(e.from?.trim() ?? "");
    if (m && m[1]!.toLowerCase() === device.toLowerCase() && Number.isSafeInteger(Number(m[2]))) top = Math.max(top, Number(m[2]));
  }
  return top;
}
/** The next entry number of this device: one past the larger of the counter kept in localStorage per device and `floor` (the highest number already in the loaded record); the result is kept. With no usable storage, the clock. */
export function nextSeq(device: string, storage: Store | null, now = Date.now(), floor = 0): number {
  try {
    if (!storage) return now;
    const key = `orbox-tab-seq:${device}`;
    const held = Number(storage.getItem(key));
    const seq = Math.max(Number.isSafeInteger(held) && held >= 0 ? held : 0, floor) + 1;
    storage.setItem(key, String(seq));
    return seq;
  } catch { return now; }
}

/** What the confirm sheet steps: the values, where it starts, the field of the first entry they set, and the unit. */
export type Stepper = { field: "dose" | "volume_ml" | "units"; values: number[]; index: number; unit: string };
const range = (from: number, to: number, step: number) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => Number((from + i * step).toPrecision(12)));

/** An adjust node steps over its own options. A fluid steps in 50 mL and blood in 1 unit, from the quick choice's own amount. Any other entry has no stepper. */
export function stepperOf(node: EntryNode | AdjustNode): Stepper | null {
  if (node.kind === "adjust") return node.options.length ? { field: node.field, values: node.options, index: Math.max(0, node.index), unit: node.unit_label } : null;
  const first = "entries" in node.body ? node.body.entries[0] : node.body.entry;
  if (first?.group === "fluid" && typeof first.volume_ml === "number") return around("volume_ml", range(50, 2000, 50), first.volume_ml, "mL");
  if (first?.group === "blood" && typeof first.units === "number") return around("units", range(1, 10, 1), first.units, first.units === 1 ? "unit" : "units");
  return null;
}
function around(field: Stepper["field"], base: number[], at: number, unit: string): Stepper {
  const values = [...new Set([...base, at])].sort((a, b) => a - b);
  return { field, values, index: values.indexOf(at), unit };
}

/** The body with one field of its first entry set (the dose of a drug, the volume of a fluid, the units of blood). The key keeps its place, so an unchanged value gives the same bytes. */
export function withValue(body: KnobBody, field: Stepper["field"], value: number): KnobBody {
  const set = (entry: Record<string, unknown>) => ({ ...entry, [field]: value });
  return "entries" in body ? { entries: body.entries.map((entry, i) => (i === 0 ? set(entry) : entry)) } : { entry: set(body.entry) };
}
export const listOf = (body: KnobBody): Record<string, unknown>[] => ("entries" in body ? body.entries : [body.entry]);

/** The stored line of a body as the page words it ("Fentanyl 50 mcg"); a pair reads "A + B". */
export const lineOfBody = (body: KnobBody): string => listOf(body).map((entry) => entryLine({ id: "t", t: "2000-01-01T00:00:00Z", made_at: "2000-01-01T00:00:00Z", by: "tablet", ...entry } as never, "2000-01-01T00:00:00Z")).join(" + ");

/** The time of a tablet entry: the wall clock, to the second, in UTC (the knob sends its clock the same way). */
export const stamp = (now = new Date()) => now.toISOString().replace(/\.\d{3}Z$/, "Z");

/** The add request the page sends: the dock's shape ({ caseId, action: "add", entries }) with `t` and `from` on every entry, and the `ot` the server checks against the OT's active case. */
export function addRequest(caseId: string, device: string, seq: number, body: KnobBody, t = stamp(), ot?: string): Record<string, unknown> {
  return { caseId, action: "add", by: `Tablet ${device}`, ...(ot ? { ot } : {}), entries: listOf(body).map((entry) => ({ t, ...entry, from: fromOf(device, seq) })) };
}
/** The void request: the existing action, the ids the server gave back, the tablet's `by` and its `ot`. The server routes it by the tablet `by`, never as a knob void. */
export const voidRequest = (caseId: string, device: string, ids: string[], ot?: string): Record<string, unknown> => ({ caseId, action: "void", ids, by: `Tablet ${device}`, ...(ot ? { ot } : {}) });
