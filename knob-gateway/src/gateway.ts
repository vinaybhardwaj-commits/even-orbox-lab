import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer as createHttp, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createServer as createHttps } from "node:https";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { AppError, createAppClient, type AppClient, type AppEntry } from "./app-client.js";
import { DEVICE_NAME, isLoopback, type Config } from "./config.js";
import { createSeqStore } from "./state.js";
import { cleanEntry } from "../vendor/app-model.js";
import { tokenMatches } from "./token.js";

const MAX_FRAME = 16 * 1024;
const HELLO_WITHIN_MS = 5000;
const CASE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
/** The `from` of an entry: "knob:<device>:<seq>", at most 60 characters (the record keeps 60). */
export const fromOf = (device: string, seq: number) => `knob:${device}:${seq}`;
/** The only fields of an entry the gateway passes on: what the app's `cleanEntry` reads (t and from are set by the gateway). Values must be text or numbers.
 *  It must hold every field a menu body can hold: src/lib/knob/every-item.test.mjs checks that against the app's menus. */
const COPIED = ["group", "entry", "name", "dose", "unit", "route", "mode", "status", "volume_ml", "units", "site", "text"] as const;
/** The fields compared when a seq comes again: does the entry on record equal the entry now sent? */
const COMPARED = ["group", "entry", "name", "dose", "unit", "volume_ml", "units", "mode", "status", "t"] as const;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const REUSED = "That entry number was already used for a different entry.";
/** The error for an entry or a void that its case no longer takes. The knob keeps the entry and shows "Not sent: case closed". */
export const CASE_CLOSED = "case_closed";
/** The app's error for an entry on a signed record. Knob software that sends `off` knows the word; older software would print it, so it gets the sentence. */
export const RECORD_SIGNED = "record_signed";
const SIGNED_LINE = "The record is signed, so nothing was stored.";
/** The app's sentence for a cancel on a signed record names the signer. The knob gets one without the name. */
const undoLine = (e: AppError): string => (e.status === 409 && e.message.startsWith("The record was signed") ? "The record is signed, so nothing was cancelled." : e.message);
/** The largest `off`: how many minutes before the press the stated time of an event may be. */
const MAX_OFF = 60;
/** A knob may void its own last entry from the previous case for this long after the store. */
const LAST_VOID_MS = 10000;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const refused = "That message is not allowed.";
const tooFast = "Too many messages. Wait a moment and send again.";
/** The message for the app's menu answer. `late: true` goes beside the menu only when the app says it: the knob sends a refused entry again only after it has seen that word on this link. */
const menuMessage = (menu: unknown): Record<string, unknown> => (menu ? { type: "menu", menu, ...(isObject(menu) && menu.late === true ? { late: true } : {}) } : { type: "no_case" });

/** The body of an `entry` message: exactly `{ entry }` or `{ entries }`. Returns the shape to send (t and from are added by the caller) or one plain line. */
export function checkBody(body: unknown): { shape: "entry" | "entries"; items: Record<string, unknown>[] } | string {
  if (!isObject(body)) return "That is not an entry.";
  const keys = Object.keys(body);
  if (keys.length !== 1 || (keys[0] !== "entry" && keys[0] !== "entries")) return "That is not an entry.";
  const raw = keys[0] === "entry" ? [body.entry] : body.entries;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10) return "That is not an entry.";
  const items: Record<string, unknown>[] = [];
  for (const item of raw) {
    if (!isObject(item) || "action" in item) return "That is not an entry.";
    const copy: Record<string, unknown> = {};
    for (const key of COPIED) {
      const value = Object.hasOwn(item, key) ? item[key] : undefined;
      if (value === undefined) continue;
      if (typeof value !== "string" && !(typeof value === "number" && Number.isFinite(value))) return "That is not an entry.";
      copy[key] = value;
    }
    items.push(copy);
  }
  return { shape: keys[0], items };
}

/** The fields that tell one stored entry from another. Both sides come from the app's own `cleanEntry`: the sent entry is cleaned with it, the stored one was. */
const matches = (stored: Record<string, unknown>, cleaned: Record<string, unknown>): boolean => COMPARED.every((field) => JSON.stringify(stored[field] ?? null) === JSON.stringify(cleaned[field] ?? null));
/** The entry as the record route would store it, or null when the app would refuse it (then nothing on record can be a copy of it). */
const cleanedOf = (item: Record<string, unknown>): Record<string, unknown> | null => { try { return cleanEntry(item); } catch { return null; } };
/** A hash of the entries as the device sent them: the same bytes again give the same hash. */
const bodyHash = (items: Record<string, unknown>[]): string => sha(JSON.stringify(items.map((item) => [...COMPARED.map((field) => item[field] ?? null), item.site ?? null, item.text ?? null])));

/** The stored line as a generic join of the fields the app kept. The menu's own `line` (the app's words) is what the device shows first; this is the fallback in the ack. */
export function lineOf(entries: Pick<AppEntry, "entry" | "name" | "dose" | "unit" | "volume_ml" | "units" | "text">[]): string {
  return entries.map((e) => {
    const head = e.name ?? e.entry.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
    const parts = [head];
    if (typeof e.dose === "number") parts.push(`${e.dose}${e.unit ? ` ${e.unit}` : ""}`);
    if (typeof e.volume_ml === "number") parts.push(`${e.volume_ml} mL`);
    if (typeof e.units === "number") parts.push(`${e.units} ${e.units === 1 ? "unit" : "units"}`);
    if (e.text) parts.push(e.text);
    return parts.join(" ");
  }).join(" + ");
}

export type Gateway = { start(): Promise<{ port: number }>; stop(): Promise<void> };
type Options = { activePollMs?: number; appTimeoutMs?: number; log?: (line: Record<string, unknown>) => void; app?: AppClient; now?: () => Date };

export function createGateway(config: Config, options: Options = {}): Gateway {
  const app = options.app ?? createAppClient(config.appBaseUrl, options.appTimeoutMs);
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ ts: now().toISOString(), ...line })}\n`));
  const seqs = createSeqStore(config.stateDir, (line) => log(line));
  const locks = new Map<string, Promise<unknown>>();
  const stamps = new Map<string, number[]>();
  const failures = new Map<string, number[]>();
  /** The last seq stored per device (memory only: it serves the 10 s void of the previous case). */
  const lastSeq = new Map<string, number>();
  const nowMs = () => now().getTime();
  /** Per device: the last message of any kind (ISO) and the firmware named in the last hello. Memory only. */
  const seenAt = new Map<string, { at: string; fw: string | null }>();
  const touch = (device: string, fw?: string | null) => { const held = seenAt.get(device); seenAt.set(device, { at: now().toISOString(), fw: fw === undefined ? held?.fw ?? null : fw }); };
  /** Cursor pass-through. The limit caps POSTs (at most 12 per second per device, own limit, apart from entries), never the information: every valid cursor replaces the pending slot (latest wins) and the newest is sent as soon as nothing is in flight and the rate allows. */
  const CURSOR_PER_SECOND = 12;
  const CURSOR_MAX_BYTES = 4096;
  type CursorLane = { inflight: boolean; pending: string | null; sent: number[]; timer: ReturnType<typeof setTimeout> | null };
  const cursorLanes = new Map<string, CursorLane>();
  function pumpCursor(device: string, lane: CursorLane): void {
    if (lane.inflight || lane.pending === null || lane.timer) return;
    const t = nowMs();
    lane.sent = lane.sent.filter((at) => t - at < 1000);
    if (lane.sent.length >= CURSOR_PER_SECOND) {
      const wait = Math.max(5, lane.sent[0]! + 1000 - t);
      lane.timer = setTimeout(() => { lane.timer = null; pumpCursor(device, lane); }, wait);
      lane.timer.unref?.();
      return;
    }
    const json = lane.pending;
    lane.pending = null;
    lane.inflight = true;
    lane.sent.push(t);
    void app.cursor(json).catch(() => ({ ok: false, status: 0 })).then((result) => {
      if (!result.ok) log({ ev: "cursor", device, ok: false, status: result.status });
      lane.inflight = false;
      pumpCursor(device, lane);
    });
  }
  function forwardCursor(device: string, msg: Record<string, unknown>): void {
    const ot = config.devices[device]?.ot ?? null;
    if (ot === null || !isObject(msg.cursor)) return;
    // A case id is the active case's id, or null on the no-case screen (the app takes null only there).
    if (msg.caseId !== null && (typeof msg.caseId !== "string" || !CASE_ID.test(msg.caseId))) return;
    const json = JSON.stringify({ ot, device, caseId: msg.caseId, cursor: msg.cursor, at: now().toISOString() });
    if (Buffer.byteLength(json, "utf8") > CURSOR_MAX_BYTES) { log({ ev: "cursor", device, ok: false, error: "too long" }); return; }
    let lane = cursorLanes.get(device);
    if (!lane) { lane = { inflight: false, pending: null, sent: [], timer: null }; cursorLanes.set(device, lane); }
    lane.pending = json;
    pumpCursor(device, lane);
  }
  /** The active case of the OT the device is bound to (null: none, or a device with no OT). Read from the app each time: nothing is cached for a write. */
  const activeOf = async (device: string): Promise<string | null> => { const ot = config.devices[device]?.ot ?? null; return ot === null ? null : app.active(ot); };
  
  const withLock = <T>(key: string, step: () => Promise<T>): Promise<T> => {
    const run = (locks.get(key) ?? Promise.resolve()).then(step, step);
    const tail = run.catch(() => undefined);
    locks.set(key, tail);
    void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
    return run;
  };
  /** At most `maxPerSecond` messages in any 1000 ms, per key. */
  const allowed = (key: string): boolean => {
    const t = Date.now();
    const recent = (stamps.get(key) ?? []).filter((at) => t - at < 1000);
    if (recent.length >= config.maxPerSecond) { stamps.set(key, recent); return false; }
    recent.push(t);
    stamps.set(key, recent);
    return true;
  };
  /** Failed hellos are counted per address and device name. It only decides whether a failure is logged: a hello with a valid token is never refused because of it. */
  const failedHello = (key: string): boolean => {
    const t = Date.now();
    if (failures.size > 2000) for (const [k, list] of failures) if (!list.some((at) => t - at < 60000)) failures.delete(k);
    const recent = (failures.get(key) ?? []).filter((at) => t - at < 60000);
    recent.push(t);
    failures.set(key, recent);
    return recent.length > 10;
  };

  /** GET /status: who is linked now. No tokens, hashes, addresses or case data. */
  const statusBody = () => {
    const linked = new Set([...sessions].map((s) => s.device));
    const devices: Record<string, { linked: boolean; lastSeenAt: string | null; fw: string | null }> = {};
    for (const name of Object.keys(config.devices)) { const held = seenAt.get(name); devices[name] = { linked: linked.has(name), lastSeenAt: held?.at ?? null, fw: held?.fw ?? null }; }
    return { devices, now: now().toISOString() };
  };
  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "GET" && (req.url ?? "").split("?")[0] === "/status") {
      res.statusCode = 200; res.setHeader("content-type", "application/json"); res.setHeader("cache-control", "no-store"); res.end(JSON.stringify(statusBody()));
      return;
    }
    res.statusCode = 404; res.end();
  };

  let server: HttpServer | null = null;
  let wss: WebSocketServer | null = null;

  /** `told` gives the case this knob was last sent (null: no_case, undefined: nothing yet). It only marks the log line of a late entry. */
  async function addEntry(device: string, msg: Record<string, unknown>, told: () => string | null | undefined): Promise<Record<string, unknown>> {
    const seq = msg.seq as number;
    const fail = (error: string, retry = false) => ({ type: "ack", seq, ok: false, error, ...(retry ? { retry: true } : {}) });
    if (typeof msg.caseId !== "string" || !CASE_ID.test(msg.caseId)) return fail("That case is not known.");
    if (typeof msg.t !== "string" || msg.t.length > 40 || !Number.isFinite(Date.parse(msg.t))) return fail("The entry has no time.");
    const body = checkBody(msg.body);
    if (typeof body === "string") return fail(body);
    // `off` says how many minutes before the press the stated time `t` is. It is absent from older knob software, and it is no part of the entry itself.
    const off = msg.off;
    if (off !== undefined && !(typeof off === "number" && Number.isInteger(off) && off >= 0 && off <= MAX_OFF)) return fail("That is not an entry.");
    const caseId = msg.caseId;
    const t = msg.t;
    /** The moment of the press (t + off), which the app checks against the time its case was active. Unknown without `off`. */
    const pressed = off === undefined ? null : new Date(Date.parse(t) + off * 60000);
    if (pressed && !Number.isFinite(pressed.getTime())) return fail("The entry has no time.");
    const made = pressed?.toISOString();
    const from = fromOf(device, seq);
    const items = body.items.map((item) => ({ ...item, t }));
    const cleaned = items.map(cleanedOf);
    const h = bodyHash(items);
    const reused = () => { log({ ev: "entry", device, seq, case: caseId, ok: false, reused: true }); return fail(REUSED); };
    try {
      return await withLock(`${device}`, async () => {
        // A seq that was used for another case, time or body is never a resend.
        const known = await seqs.get(device, seq);
        if (known && known.t !== undefined && known.h !== undefined && (known.caseId !== caseId || known.t !== t || known.h !== h)) return reused();
        // ... and neither is a seq the records already hold on another case, even with the state lost.
        const elsewhere = (await seenSeqs()).get(device)?.get(seq);
        if (elsewhere !== undefined && elsewhere !== caseId) return reused();
        /** What the record holds under this number, cancelled or not: null when nothing, "other" when it is not the entry now sent. */
        const onRecord = (entries: AppEntry[]): AppEntry[] | "other" | null => {
          const held = entries.filter((item) => item.from === from && !item.voids);
          if (!held.length) return null;
          return held.length !== items.length || held.some((item, i) => cleaned[i] === null || !matches(item as unknown as Record<string, unknown>, cleaned[i]!)) ? "other" : held;
        };
        // The same `from` means this entry was written once already: report it and write nothing (if it is the same entry).
        const held = onRecord((await app.record(caseId)).entries);
        if (held === "other") return reused();
        if (held) {
          const ids = held.map((item) => item.id);
          await keep(device, seq, caseId, { caseId, t, h, ids, ...(known?.at !== undefined ? { at: known.at } : {}) }, false);
          log({ ev: "entry", device, seq, case: caseId, ok: true, dup: true });
          return { type: "ack", seq, ok: true, ids, line: lineOf(held), dup: true };
        }
        // The app decides whether this case takes the entry: it knows when the case was active and whether its record is signed. A knob with no OT never had an active case.
        const ot = config.devices[device]?.ot ?? null;
        if (ot === null) { log({ ev: "entry", device, seq, case: caseId, ok: false, closed: true }); return fail(CASE_CLOSED); }
        const sent = items.map((item) => ({ ...item, from }));
        let done: { ids: string[]; entries: AppEntry[] };
        try {
          done = await app.add(caseId, `Knob ${device}`, body.shape === "entry" ? { entry: sent[0] } : { entries: sent }, ot, made);
        } catch (error) {
          // No answer (timeout, dropped connection): the app may have written the entry. A refusal (409): an earlier send of this entry may have been written after the check above.
          // Look for its `from` before the device hears no.
          if (!(error instanceof AppError) || (error.status !== 0 && error.status !== 409)) throw error;
          const after = await app.record(caseId).catch(() => null);
          if (!after && error.status === 409) throw new AppError("The entry could not be checked just now. Try again.", 0, true);
          const found = after ? onRecord(after.entries) : null;
          if (found === "other") return reused();
          if (!found) throw error;
          done = { ids: found.map((item) => item.id), entries: found };
          log({ ev: "entry", device, seq, case: caseId, recovered: true });
        }
        if (done.ids.length !== sent.length) throw new AppError("The record did not confirm the entry. Try again.", 502, true);
        await keep(device, seq, caseId, { caseId, t, h, ids: done.ids, at: nowMs() }, true);
        log({ ev: "entry", device, seq, case: caseId, ok: true, ...(told() !== caseId ? { late: true } : {}) });
        return { type: "ack", seq, ok: true, ids: done.ids, line: lineOf(done.entries) };
      });
    } catch (error) {
      const e = error instanceof AppError ? error : new AppError("The entry could not be saved just now. Try again.", 0, true);
      const signed = e.status === 409 && e.message === RECORD_SIGNED;
      log({ ev: "entry", device, seq, case: caseId, ok: false, status: e.status, ...(e.status === 409 && e.message === CASE_CLOSED ? { closed: true } : {}), ...(signed ? { signed: true } : {}) });
      return fail(signed && off === undefined ? SIGNED_LINE : e.message, e.transient);
    }
  }

  /** The entry is written already when this runs: a state file that cannot be written must not turn the ack into a retry loop (the record's `from` still guards a resend). */
  async function keep(device: string, seq: number, caseId: string, info: { caseId: string; t: string; h: string; ids: string[]; at?: number }, added: boolean): Promise<void> {
    // Only a real add opens the 10 s void window and becomes the "last" entry; a resend of a stored entry never does.
    if (added && seq >= (lastSeq.get(device) ?? 0)) lastSeq.set(device, seq);
    (seen?.get(device) ?? seen?.set(device, new Map()).get(device))?.set(seq, caseId);
    try { await seqs.put(device, seq, info); } catch { log({ ev: "state-write-failed", device, seq }); }
  }

  /** device -> seq -> case, for every `knob:<device>:<seq>` entry on any case the app lists. Built once (from the records), then kept up to date by this gateway's own writes. */
  let seen: Map<string, Map<number, string>> | null = null;
  let building: Promise<Map<string, Map<number, string>>> | null = null;
  const FROM_KNOB = /^knob:([a-z0-9-]{1,16}):(\d{1,16})$/;
  function seenSeqs(): Promise<Map<string, Map<number, string>>> {
    if (seen) return Promise.resolve(seen);
    building ??= (async () => {
      const map = new Map<string, Map<number, string>>();
      let ids: string[] = [];
      try {
        const json = (await app.cases()) as { cases?: unknown } | null;
        ids = Array.isArray(json?.cases) ? (json.cases as unknown[]).flatMap((item) => (isObject(item) && typeof item.id === "string" ? [item.id] : [])) : [];
      } catch (error) {
        if (!(error instanceof AppError && error.status === 404)) throw error;
        log({ ev: "case-index-unavailable" }); // an app without the cases route: the state and the record of the case still guard
      }
      for (const id of ids) {
        let record;
        try { record = await app.record(id); } catch (error) {
          if (error instanceof AppError && error.status === 0) throw error; // the app is unreachable: try again later
          log({ ev: "case-index-skipped", case: id }); // one case that cannot be read must not stop the knob on every other case
          continue;
        }
        for (const entry of record.entries) {
          const m = typeof entry.from === "string" ? FROM_KNOB.exec(entry.from) : null;
          if (m) (map.get(m[1]!) ?? map.set(m[1]!, new Map()).get(m[1]!))!.set(Number(m[2]), id);
        }
      }
      seen = map;
      return map;
    })().finally(() => { building = null; });
    return building;
  }

  async function undoEntry(device: string, seq: number): Promise<Record<string, unknown>> {
    const fail = (error: string, retry = false) => ({ type: "undone", seq, ok: false, error, ...(retry ? { retry: true } : {}) });
    try {
      return await withLock(`${device}`, async () => {
        const info = await seqs.get(device, seq);
        if (!info) return fail("That entry is not known.");
        // First: was all of it cancelled already? A cancel that worked and whose answer was lost comes again, maybe after its case closed; "case_closed" would tell the person it was not undone.
        const look = async () => {
          const record = await app.record(info.caseId);
          const cancelled = new Set(record.entries.flatMap((item) => (item.voids ? [item.voids] : [])));
          // By its number too: the ids kept here can be older than the record (it was started over and the knob sent the entry again).
          const parts = record.entries.filter((item) => !item.voids && (info.ids.includes(item.id) || item.from === fromOf(device, seq)));
          return { shown: parts.length > 0, live: parts.flatMap((item) => (cancelled.has(item.id) ? [] : [item.id])) };
        };
        const already = () => { log({ ev: "undo", device, seq, case: info.caseId, ok: true, already: true }); return { type: "undone", seq, ok: true }; };
        const { shown, live } = await look();
        // Only a record that shows the entry as cancelled proves it. One that does not show it at all can be an empty store (a disk that is not there, a wrong setting): a closed case then gets "case_closed", as before.
        if (shown && live.length === 0) return already();
        // Only the active case takes a void too. One exception: the device's own last entry from the previous case, within 10 s of its store.
        if ((await activeOf(device)) !== info.caseId) {
          const own = lastSeq.get(device) === seq && info.at !== undefined && nowMs() - info.at >= 0 && nowMs() - info.at <= LAST_VOID_MS;
          if (!own) { log({ ev: "undo", device, seq, case: info.caseId, ok: false, closed: true }); return fail(CASE_CLOSED); }
        }
        if (live.length === 0) return already(); // started over: it is not on the record any more
        try { await app.voidIds(info.caseId, `Knob ${device}`, live, config.devices[device]?.ot ?? null); } catch (error) {
          // Cancelled by someone else between the read and the write: that is the wanted end state.
          if (error instanceof AppError && error.status === 409 && (await look()).live.length === 0) return { type: "undone", seq, ok: true };
          throw error;
        }
        log({ ev: "undo", device, seq, case: info.caseId, ok: true });
        return { type: "undone", seq, ok: true };
      });
    } catch (error) {
      const e = error instanceof AppError ? error : new AppError("The entry could not be cancelled just now. Try again.", 0, true);
      log({ ev: "undo", device, seq, ok: false, status: e.status });
      return fail(undoLine(e), e.transient);
    }
  }

  async function handle(socket: WebSocket, session: { device: string | null }, msg: Record<string, unknown>): Promise<void> {
    const send = (value: Record<string, unknown>) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(value)); };
    const device = session.device as string;
    const seqOk = typeof msg.seq === "number" && Number.isSafeInteger(msg.seq) && msg.seq >= 1;
    switch (msg.type) {
      case "menu": {
        // The knob never picks a case: whatever caseId it names, the answer is the menu of the OT's active case, or "no_case".
        try {
          const id = await activeOf(device);
          const menu = id === null ? null : await app.menu(id);
          const live = [...sessions].find((s) => s.socket === socket);
          if (live) live.last = id;
          send({ ...menuMessage(menu), now: now().toISOString() }); // `now` only in an answer: the knob knows when it asked, so it can correct its clock with it
        } catch (error) { send({ type: "error", for: "menu", error: error instanceof AppError ? error.message : "The menu could not be read just now." }); }
        return;
      }
      case "entry": {
        if (!seqOk) { send({ type: "error", error: refused }); return; }
        const live = [...sessions].find((s) => s.socket === socket);
        send(await addEntry(device, msg, () => live?.last));
        return;
      }
      case "undo": {
        if (!seqOk) { send({ type: "error", error: refused }); return; }
        send(await undoEntry(device, msg.seq as number));
        return;
      }
      default:
        log({ ev: "refused", device });
        send({ type: "error", error: refused });
    }
  }

  /** The connected knobs and the case each was last told about (undefined: nothing yet). The follower compares it with the OT's active case. */
  type Live = { socket: WebSocket; device: string; last: string | null | undefined };
  const sessions = new Set<Live>();
  /** Tell one knob where its OT stands now: a menu for the active case, or no_case. Does nothing when the knob was told already (unless `force`). A read that fails leaves it for the next round. */
  async function follow(live: Live, force = false): Promise<void> {
    try {
      const id = await activeOf(live.device);
      if (!force && live.last === id) return;
      const menu = id === null ? null : await app.menu(id);
      if (live.socket.readyState !== live.socket.OPEN) return;
      live.last = id;
      live.socket.send(JSON.stringify(menuMessage(menu)));
      log({ ev: "active", device: live.device, case: id });
    } catch { /* the app is not reachable: the next round tries again */ }
  }
  let follower: ReturnType<typeof setInterval> | null = null;

  function onConnection(socket: WebSocket, ip: string): void {
    const session = { device: null as string | null };
    let live: Live | null = null;
    const send = (value: Record<string, unknown>) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(value)); };
    const helloTimer = setTimeout(() => socket.close(4001, "hello needed"), HELLO_WITHIN_MS);
    let alive = true;
    const pinger = setInterval(() => { if (!alive) { socket.terminate(); return; } alive = false; try { socket.ping(); } catch { /* closing */ } }, 30000);
    socket.on("pong", () => { alive = true; });
    socket.on("close", () => { clearTimeout(helloTimer); clearInterval(pinger); if (live) sessions.delete(live); });
    socket.on("error", () => { /* the close event follows */ });

    let chain: Promise<unknown> = Promise.resolve();
    const internal = (error: unknown) => {
      log({ ev: "error", where: "message", kind: error instanceof Error ? error.name : typeof error });
      send({ type: "error", error: "That could not be done just now. Try again." });
    };
    socket.on("message", (data: RawData, isBinary: boolean) => {
      try {
        if (isBinary) { socket.close(4003, "text only"); return; }
        let msg: unknown;
        try { msg = JSON.parse(data.toString("utf8")); } catch { send({ type: "error", error: "That message could not be read." }); return; }
        if (!isObject(msg) || typeof msg.type !== "string") { send({ type: "error", error: refused }); return; }
        if (session.device === null) {
          // The first message must be hello. Nothing else is read before it.
          if (msg.type !== "hello") { socket.close(4401, "refused"); return; }
          const name = msg.device;
          // Own keys only: "constructor" or "__proto__" is a name that passes the pattern but is no device.
          const stored = typeof name === "string" && DEVICE_NAME.test(name) && Object.hasOwn(config.devices, name) ? config.devices[name]!.tokenHash : undefined;
          if (typeof name !== "string" || !tokenMatches(msg.token, stored)) {
            const flood = failedHello(`${ip}|${typeof name === "string" ? name.slice(0, 40) : ""}`);
            if (!flood) log({ ev: "hello", ok: false });
            socket.close(4401, "refused");
            return;
          }
          clearTimeout(helloTimer);
          session.device = name;
          touch(name, typeof msg.fw === "string" ? msg.fw.slice(0, 32) : null);
          log({ ev: "hello", device: name, ok: true, fw: typeof msg.fw === "string" ? msg.fw.slice(0, 32) : undefined });
          send({ type: "welcome", now: now().toISOString() });
          live = { socket, device: name, last: undefined };
          sessions.add(live);
          void follow(live, true); // the knob learns its OT's active case at once
          return;
        }
        touch(session.device);
        // A cursor has its own limit (on POSTs, not on state) and no reply, and never uses up the entry limit.
        if (msg.type === "cursor") {
          if (typeof msg.seq === "number" && Number.isSafeInteger(msg.seq)) forwardCursor(session.device, msg);
          return;
        }
        if (!allowed(session.device)) {
          const seq = typeof msg.seq === "number" && Number.isSafeInteger(msg.seq) ? msg.seq : undefined;
          if (seq !== undefined && msg.type === "entry") send({ type: "ack", seq, ok: false, error: tooFast, retry: true });
          else if (seq !== undefined && msg.type === "undo") send({ type: "undone", seq, ok: false, error: tooFast, retry: true });
          else send({ type: "error", error: tooFast, retry: true });
          return;
        }
        if (msg.type === "hello") { send({ type: "error", error: refused }); return; }
        // One message at a time per connection, so replies keep the order of the requests.
        chain = chain.then(() => handle(socket, session, msg as Record<string, unknown>)).catch(internal);
      } catch (error) {
        internal(error);
        if (session.device === null) { try { socket.close(4401, "refused"); } catch { /* closing */ } }
      }
    });
  }

  return {
    async start() {
      if (!config.tls && !(config.plainWs && isLoopback(config.host))) throw new Error("Plain ws is for local tests only: it must bind a loopback address.");
      if (config.tls) {
        server = createHttps({ cert: readFileSync(config.tls.certFile), key: readFileSync(config.tls.keyFile), minVersion: "TLSv1.2" }, onRequest);
      } else {
        server = createHttp(onRequest);
      }
      void seenSeqs().catch(() => undefined); // build the index now; a failure is retried by the first entry
      wss = new WebSocketServer({ server, maxPayload: MAX_FRAME });
      wss.on("connection", (socket, req) => { try { onConnection(socket, req.socket.remoteAddress ?? "unknown"); } catch { log({ ev: "error", where: "connection" }); socket.terminate(); } });
      wss.on("error", () => log({ ev: "error", where: "server" }));
      await new Promise<void>((resolve, reject) => { server!.once("error", reject); server!.listen(config.port, config.host, () => resolve()); });
      follower = setInterval(() => { for (const live of [...sessions]) void follow(live); }, options.activePollMs ?? 5000);
      return { port: (server.address() as AddressInfo).port };
    },
    async stop() {
      if (follower) { clearInterval(follower); follower = null; }
      for (const lane of cursorLanes.values()) { if (lane.timer) clearTimeout(lane.timer); lane.timer = null; lane.pending = null; }
      sessions.clear();
      for (const client of wss?.clients ?? []) client.terminate();
      await new Promise<void>((resolve) => (wss ? wss.close(() => resolve()) : resolve()));
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    },
  };
}
