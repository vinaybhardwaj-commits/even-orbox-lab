import { NextResponse } from "next/server";
import { RecordError } from "@/lib/anaes-record/model";
import { readNoteContext } from "@/lib/read-case";
import { knownCaseId, readRecord, readUsual, writeRecord, writeUsual } from "@/lib/anaes-record/store";
import type { Action } from "@/lib/anaes-record/apply";
import { activeOf, hostAllowed, madeWhileActive, otShaped } from "@/lib/knob/active";
import { thingOf } from "@/lib/knob/late-rule";
import { cleanEntry } from "@/lib/anaes-record/model";
import { OFFSETS_MIN } from "@/lib/anaes-record/vocab";
import { knobDevices } from "./active/knobs";
import { tabletDevices } from "./active/tablets";

export const dynamic = "force-dynamic";

/** The largest request body the route reads. */
const MAX_BODY = 64 * 1024;

const reply = (error: string, status: number) => NextResponse.json({ error }, { status });
const fail = (error: unknown) => {
  if (error instanceof RecordError) return NextResponse.json({ error: error.message, ...(error.missing ? { missing: error.missing } : {}) }, { status: error.status });
  console.error("anaes-record:", error instanceof Error ? error.message : "unknown");
  return reply("The record could not be saved just now. Please try again.", 500);
};

/** The body as text, or null when it is over the limit (read piece by piece, so a long body is never held whole). */
async function readBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { void reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** GET ?caseId=: the record of the case (an empty one when none was written). */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  // ?usual=<name>: the recovery orders kept under that name ("My usual").
  if (params.has("usual")) {
    try { return NextResponse.json({ usual: await readUsual(params.get("usual") ?? "") }, { headers: { "cache-control": "no-store" } }); } catch (error) { return fail(error); }
  }
  const caseId = params.get("caseId") ?? "";
  if (!caseId) return reply("Give the case to read.", 400);
  try {
    if (!(await knownCaseId(caseId))) return reply("That case is not known.", 404);
    return NextResponse.json({ record: await readRecord(caseId), now: new Date().toISOString() }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return fail(error); }
}

const KNOB_FROM = /^knob:([a-z0-9-]{1,16}):(\d{1,16})$/;
/** The `by` of a knob, exactly as the gateway writes it: "Knob <device-name>". Tested after Unicode NFKC and with format characters (zero-width marks and the like) removed, so full-width letters, NBSP and a zero-width space do not hide it. A person's name that only starts with "Knob" ("Knobloch", "knobby") is not a knob. */
const knobLikeBy = (by: unknown): boolean => typeof by === "string" && /^knob\s[a-z0-9-]{1,16}$/i.test(by.normalize("NFKC").replace(/\p{Cf}/gu, "").trim());
/** An add is a knob add when any entry's `from`, after the app's own cleaning (trimmed), starts with knob: (the raw text is tested too), or when its `by` looks like a knob. */
function isKnobAdd(body: Record<string, unknown>): boolean {
  if (knobLikeBy(body.by)) return true;
  const items = Array.isArray(body.entries) ? body.entries : [body.entry];
  return items.some((item) => {
    const raw = (item as { from?: unknown } | null)?.from;
    if (typeof raw !== "string") return false;
    if (raw.trim().toLowerCase().startsWith("knob:")) return true;
    try { return String((cleanEntry(item) as { from?: unknown }).from ?? "").toLowerCase().startsWith("knob:"); } catch { return false; }
  });
}
/** "marked": the caller says it is a knob (`by` in the knob form, or an `ot`). "entry": a target entry has a knob `from` (the entry decides, not the spelling of `by`); the dock cancelling it sends neither mark. */
async function knobVoidKind(body: Record<string, unknown>): Promise<"marked" | "entry" | null> {
  if (knobLikeBy(body.by) || body.ot !== undefined) return "marked";
  const ids = Array.isArray(body.ids) ? body.ids : [body.id];
  const record = await readRecord(String(body.caseId));
  return record.entries.some((e) => ids.includes(e.id) && typeof e.from === "string" && e.from.trim().toLowerCase().startsWith("knob:")) ? "entry" : null;
}
/** The devices a write names: the device in each knob `from` (knob:<device>:<seq>, after trimming) and the one in a knob-form `by`. A knob `from` with no readable device names "?", which is no device's. */
function namedDevices(body: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (knobLikeBy(body.by)) out.push(String(body.by).normalize("NFKC").replace(/\p{Cf}/gu, "").trim().split(/\s+/)[1]!.toLowerCase());
  for (const item of body.action === "add" ? (Array.isArray(body.entries) ? body.entries : [body.entry]) : []) {
    const raw = (item as { from?: unknown } | null)?.from;
    if (typeof raw === "string" && raw.trim().toLowerCase().startsWith("knob:")) out.push(/^knob:([a-z0-9-]{1,16}):\d{1,16}$/i.exec(raw.trim())?.[1]?.toLowerCase() ?? "?");
  }
  return out;
}
/** False when the write names a device that is not the knob bound to its OT in the knob setting. */
async function namesBoundDevice(body: Record<string, unknown>): Promise<boolean> {
  const named = namedDevices(body);
  if (!named.length || !otShaped(body.ot)) return true;
  const bound = (await knobDevices())[body.ot.toUpperCase()]?.toLowerCase();
  return !!bound && named.every((device) => device === bound);
}
const NOT_BOUND = "That knob is not set up for this operating room, so nothing was stored.";
/** The longest time a person can put between the event and the press. */
const MAX_OFF_MS = Math.max(...OFFSETS_MIN) * 60000;
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;
/** When the press of a knob add may have happened, as [earliest, latest] pairs: all must be inside the case's time. `made` says it exactly; without it (older knob software) the press was between each entry's `t` and `t` + the largest time choice. Null: `made` is there and is not a time. `made` is used for this check only and is never stored. */
function pressTimes(body: Record<string, unknown>): [number, number][] | null {
  if (body.made !== undefined) {
    const made = typeof body.made === "string" && body.made.length <= 40 && ISO_TIME.test(body.made) ? Date.parse(body.made) : NaN;
    return Number.isFinite(made) ? [[made, made]] : null;
  }
  const items = Array.isArray(body.entries) ? body.entries : [body.entry];
  const times = new Set(items.map((item) => { const t = (item as { t?: unknown } | null)?.t; return typeof t === "string" ? Date.parse(t) : NaN; }));
  return [...times].map((t) => [t, t + MAX_OFF_MS]);
}
/** Every target is an entry of this device (`from` knob:<device>:<seq>), made less than 10 s ago, and the device's newest entry in this record. */
async function ownLastWithin10s(body: Record<string, unknown>): Promise<boolean> {
  const device = typeof body.by === "string" ? /^knob\s+([a-z0-9-]{1,16})$/i.exec(body.by.trim())?.[1]?.toLowerCase() : undefined;
  const ids = Array.isArray(body.ids) ? body.ids : [body.id];
  if (!device || !ids.length || ids.some((id) => typeof id !== "string")) return false;
  const record = await readRecord(String(body.caseId));
  const seqOf = (from: unknown) => { const m = typeof from === "string" ? KNOB_FROM.exec(from) : null; return m && m[1] === device ? Number(m[2]) : null; };
  const mine = record.entries.flatMap((e) => (!e.voids && seqOf(e.from) !== null ? [{ e, seq: seqOf(e.from)! }] : []));
  const newest = Math.max(-1, ...mine.map((m) => m.seq));
  return ids.every((id) => { const hit = mine.find((m) => m.e.id === id); return !!hit && hit.seq === newest && Date.now() - Date.parse(hit.e.made_at) <= 10000 && Date.now() - Date.parse(hit.e.made_at) >= -1000; });
}

const TAB_FROM = /^tab:([a-z0-9-]{1,16}):(\d{1,16})$/i;
const NOT_BOUND_TAB = "That tablet is not set up for this operating room, so nothing was stored.";
/** The device in a tablet-form `by` ("Tablet <device>", after NFKC and with format characters removed), lower case; null when `by` is not that form. */
const tabByDevice = (by: unknown): string | null => (typeof by === "string" ? /^tablet\s([a-z0-9-]{1,16})$/i.exec(by.normalize("NFKC").replace(/\p{Cf}/gu, "").trim())?.[1]?.toLowerCase() ?? null : null);
/** The `from` of each entry of an add that starts with tab: (raw, trimmed, or after the app's own cleaning); the cleaned text when it can be had. */
function tabFroms(body: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const item of Array.isArray(body.entries) ? body.entries : [body.entry]) {
    const raw = (item as { from?: unknown } | null)?.from;
    if (typeof raw !== "string") continue;
    let cleaned: string | null = null;
    try { const from = (cleanEntry(item) as { from?: unknown }).from; if (typeof from === "string") cleaned = from; } catch { /* the write refuses it later */ }
    if (raw.trim().toLowerCase().startsWith("tab:") || cleaned?.toLowerCase().startsWith("tab:")) out.push((cleaned ?? raw).trim());
  }
  return out;
}
/** An add is a tablet add only when an entry's `from` starts with tab:. A tablet-form `by` alone is not one: the dock names a 600-999 px browser "Tablet <3 chars>" and sends that as `by`. */
const isTabAdd = (body: Record<string, unknown>): boolean => tabFroms(body).length > 0;
/** Every target is an entry of this tablet (`from` tab:<device>:<seq>), made less than 10 s ago, and the device's newest entry in this record. */
async function ownTabLastWithin10s(body: Record<string, unknown>, device: string): Promise<boolean> {
  const ids = Array.isArray(body.ids) ? body.ids : [body.id];
  if (!ids.length || ids.some((id) => typeof id !== "string")) return false;
  const record = await readRecord(String(body.caseId));
  const seqOf = (from: unknown) => { const m = typeof from === "string" ? TAB_FROM.exec(from.trim()) : null; return m && m[1]!.toLowerCase() === device ? Number(m[2]) : null; };
  const mine = record.entries.flatMap((e) => (!e.voids && seqOf(e.from) !== null ? [{ e, seq: seqOf(e.from)! }] : []));
  const newest = Math.max(-1, ...mine.map((m) => m.seq));
  return ids.every((id) => { const hit = mine.find((m) => m.e.id === id); return !!hit && hit.seq === newest && Date.now() - Date.parse(hit.e.made_at) <= 10000 && Date.now() - Date.parse(hit.e.made_at) >= -1000; });
}

/** Knob adds to one case take turns, from the check for "already in the record" to the write. The knob sends an entry again when an answer is late, and two sends of one entry at the same moment would both pass the check. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(caseId: string, run: () => Promise<T>): Promise<T> {
  const mine = (turns.get(caseId) ?? Promise.resolve()).then(run, run);
  const tail = mine.catch(() => undefined);
  turns.set(caseId, tail);
  void tail.then(() => { if (turns.get(caseId) === tail) turns.delete(caseId); });
  return mine;
}

/** POST { caseId, action, ... }: add an entry, void one, set a set-up card, set a part of the close-out, sign, reopen, start over. The reply holds the record and `ids`, the ids this write created. */
export async function POST(request: Request) {
  let text: string | null;
  try { text = await readBody(request); } catch { return reply("The request could not be read.", 400); }
  if (text === null) return reply("That request is too large.", 413);
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* handled below */ }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return reply("Give the case and what to do.", 400);
  const body = parsed as Record<string, unknown>;
  if (body.action === "usual_save") {
    try { await writeUsual(typeof body.name === "string" ? body.name : "", body.orders); return NextResponse.json({ ok: true }); } catch (error) { return fail(error); }
  }
  if (typeof body.caseId !== "string" || !body.caseId || typeof body.action !== "string") return reply("Give the case and what to do.", 400);
  const known = body as Body;
  return body.action === "add" && isKnobAdd(body) ? inTurn(known.caseId, () => write(request, known)) : write(request, known);
}

type Body = Record<string, unknown> & { caseId: string; action: string };
async function write(request: Request, body: Body) {
  try {
    if (!(await knownCaseId(body.caseId))) return reply("That case is not known.", 404);
    // The case window for a close-out time comes from the case itself; a window sent by the client is dropped.
    delete body.window;
    if (body.action === "closeout" && body.part === "block") {
      const found = await readNoteContext(body.caseId).catch(() => null);
      const start = found ? Date.parse(found.manifest.clock.t0) : NaN;
      if (Number.isFinite(start)) body.window = { from: start - 3600000, to: start + found!.manifest.clock.duration_ms + 12 * 3600000 };
    }
    // A knob entry goes only to the case that was active for the knob's OT at the press; the gateway (or the sim) passes the OT as `ot`. The Host must be on the list.
    const knobAdd = body.action === "add" && isKnobAdd(body);
    if (knobAdd) {
      if (!hostAllowed(request.headers.get("host"))) return reply("That request is not allowed from there.", 403);
      if (!(await namesBoundDevice(body))) return reply(NOT_BOUND, 403);
      if (!otShaped(body.ot)) return reply("case_closed", 409);
      const times = pressTimes(body);
      if (!times) return reply("The entry has no time.", 400);
      for (const [earliest, latest] of times) if (!(await madeWhileActive(body.ot, body.caseId, earliest, latest))) return reply("case_closed", 409);
      // A signed record takes no entry. The knob gets a fixed word: the sentence of apply.ts names the signer.
      const record = await readRecord(body.caseId);
      if (record.signed) return reply("record_signed", 409);
      // A knob entry is stored once: its `from` (knob:<device>:<seq>) may not already be on this case's record (cancelled or not), nor the same thing twice in this request.
      const seen = new Set(record.entries.flatMap((entry) => (entry.from?.toLowerCase().startsWith("knob:") ? [entry.from.trim().toLowerCase()] : [])));
      const inRequest = new Set<string>();
      for (const item of Array.isArray(body.entries) ? body.entries : [body.entry]) {
        const raw = (item as { from?: unknown } | null)?.from;
        if (typeof raw !== "string" || !raw.trim().toLowerCase().startsWith("knob:")) continue;
        const key = raw.trim().slice(0, 60).toLowerCase();
        if (seen.has(key) || inRequest.has(thingOf(key, item))) return reply("That knob entry is already in the record.", 409);
        inRequest.add(thingOf(key, item));
      }
    }
    // A tablet add (the OR Box tablet page): the same guards as the knob's, with the tablet setting. A body of both kinds is refused.
    if (body.action === "add" && isTabAdd(body)) {
      if (isKnobAdd(body)) return reply("A request comes from a knob or from a tablet, not both.", 400);
      if (!hostAllowed(request.headers.get("host"))) return reply("That request is not allowed from there.", 403);
      // The bound device is checked before the active case, as for the knob.
      const bound = otShaped(body.ot) ? (await tabletDevices())[body.ot.toUpperCase()]?.toLowerCase() : undefined;
      const byDevice = tabByDevice(body.by);
      const froms = tabFroms(body);
      if (otShaped(body.ot) && (!bound || (byDevice !== null && byDevice !== bound) || froms.some((from) => TAB_FROM.exec(from)?.[1]?.toLowerCase() !== bound))) return reply(NOT_BOUND_TAB, 403);
      if (!otShaped(body.ot) || (await activeOf(body.ot)) !== body.caseId) return reply("case_closed", 409);
      const seen = new Set((await readRecord(body.caseId)).entries.flatMap((entry) => (entry.from?.trim().toLowerCase().startsWith("tab:") ? [entry.from.trim().toLowerCase()] : [])));
      const inRequest = new Set<string>();
      for (const item of Array.isArray(body.entries) ? body.entries : [body.entry]) {
        const from = tabFroms({ entry: item })[0];
        if (from === undefined) continue;
        const key = from.slice(0, 60).toLowerCase();
        if (seen.has(key) || inRequest.has(thingOf(key, item))) return reply("That tablet entry is already in the record.", 409);
        inRequest.add(thingOf(key, item));
      }
    }
    // A tablet void ("Tablet <device>" as `by` together with an `ot`; the dock never sends an `ot`, so its voids take the paths below as before): the OT's active case, or the device's own newest entry within 10 s.
    const tabVoid = body.action === "void" && body.ot !== undefined && body.ot !== null ? tabByDevice(body.by) : null;
    if (tabVoid !== null) {
      if (!hostAllowed(request.headers.get("host"))) return reply("That request is not allowed from there.", 403);
      const devices = await tabletDevices();
      const bound = otShaped(body.ot) ? [devices[body.ot.toUpperCase()]?.toLowerCase()] : Object.values(devices).map((device) => device.toLowerCase());
      if (!bound.includes(tabVoid)) return reply(NOT_BOUND_TAB, 403);
      if (!otShaped(body.ot) || (await activeOf(body.ot)) !== body.caseId) {
        if (!(await ownTabLastWithin10s(body, tabVoid))) return reply("case_closed", 409);
      }
    }
    const voidKind = body.action === "void" && tabVoid === null ? await knobVoidKind(body) : null;
    if (voidKind === "marked") {
      if (!hostAllowed(request.headers.get("host"))) return reply("That request is not allowed from there.", 403);
      if (!(await namesBoundDevice(body))) return reply(NOT_BOUND, 403);
      if (!otShaped(body.ot) || (await activeOf(body.ot)) !== body.caseId) {
        // The one exception, as in the gateway: the device's own last entry, within 10 s of its store (read from the record, not asserted by the caller).
        if (!(await ownLastWithin10s(body))) return reply("case_closed", 409);
      }
    }
    // Any other void (voidKind "entry": no knob `from`, no knob `by`, and not a tablet void with an `ot`) is allowed on any case, as for any other entry.
    let done;
    try { done = await writeRecord(body.caseId, body as unknown as Action); } catch (error) {
      // The record may have been signed between the check above and the write: the knob still gets the fixed word, not the signer's name.
      if (knobAdd && error instanceof RecordError && error.status === 409 && (await readRecord(body.caseId)).signed) return reply("record_signed", 409);
      throw error;
    }
    return NextResponse.json(done, { headers: { "cache-control": "no-store" } });
  } catch (error) { return fail(error); }
}
