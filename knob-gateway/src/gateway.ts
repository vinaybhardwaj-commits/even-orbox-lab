import { readFileSync } from "node:fs";
import { createServer as createHttp, type Server as HttpServer } from "node:http";
import { createServer as createHttps } from "node:https";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { AppError, createAppClient, type AppClient, type AppEntry } from "./app-client.js";
import { DEVICE_NAME, isLoopback, type Config } from "./config.js";
import { createSeqStore } from "./state.js";
import { tokenMatches } from "./token.js";

const MAX_FRAME = 16 * 1024;
const HELLO_WITHIN_MS = 5000;
const CASE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
/** The `from` of an entry: "knob:<device>:<seq>", at most 60 characters (the record keeps 60). */
export const fromOf = (device: string, seq: number) => `knob:${device}:${seq}`;
const STRIPPED = ["t", "from", "by", "id", "made_at", "voids"];

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const refused = "That message is not allowed.";
const tooFast = "Too many messages. Wait a moment and send again.";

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
    const copy = { ...item };
    for (const key of STRIPPED) delete copy[key];
    items.push(copy);
  }
  return { shape: keys[0], items };
}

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
type Options = { log?: (line: Record<string, unknown>) => void; app?: AppClient; now?: () => Date };

export function createGateway(config: Config, options: Options = {}): Gateway {
  const app = options.app ?? createAppClient(config.appBaseUrl);
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ ts: now().toISOString(), ...line })}\n`));
  const seqs = createSeqStore(config.stateDir);
  const locks = new Map<string, Promise<unknown>>();
  const stamps = new Map<string, number[]>();
  const failures = new Map<string, number[]>();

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
  const tooManyFailures = (ip: string): boolean => {
    const t = Date.now();
    const recent = (failures.get(ip) ?? []).filter((at) => t - at < 60000);
    failures.set(ip, recent);
    return recent.length >= 10;
  };

  let server: HttpServer | null = null;
  let wss: WebSocketServer | null = null;

  async function addEntry(device: string, msg: Record<string, unknown>): Promise<Record<string, unknown>> {
    const seq = msg.seq as number;
    const fail = (error: string, retry = false) => ({ type: "ack", seq, ok: false, error, ...(retry ? { retry: true } : {}) });
    if (typeof msg.caseId !== "string" || !CASE_ID.test(msg.caseId)) return fail("That case is not known.");
    if (typeof msg.t !== "string" || msg.t.length > 40 || !Number.isFinite(Date.parse(msg.t))) return fail("The entry has no time.");
    const body = checkBody(msg.body);
    if (typeof body === "string") return fail(body);
    const caseId = msg.caseId;
    const from = fromOf(device, seq);
    try {
      return await withLock(`${device}`, async () => {
        const record = await app.record(caseId);
        // The same `from`, cancelled or not, means this entry was written once already: report it and write nothing.
        const same = record.entries.filter((item) => item.from === from && !item.voids);
        if (same.length) {
          const ids = same.map((item) => item.id);
          await seqs.put(device, seq, { caseId, ids });
          log({ ev: "entry", device, seq, case: caseId, ok: true, dup: true });
          return { type: "ack", seq, ok: true, ids, line: lineOf(same), dup: true };
        }
        const items = body.items.map((item) => ({ ...item, t: msg.t as string, from }));
        const done = await app.add(caseId, `Knob ${device}`, body.shape === "entry" ? { entry: items[0] } : { entries: items });
        await seqs.put(device, seq, { caseId, ids: done.ids });
        log({ ev: "entry", device, seq, case: caseId, ok: true });
        return { type: "ack", seq, ok: true, ids: done.ids, line: lineOf(done.entries) };
      });
    } catch (error) {
      const e = error instanceof AppError ? error : new AppError("The entry could not be saved just now. Try again.", 0, true);
      log({ ev: "entry", device, seq, case: caseId, ok: false, status: e.status });
      return fail(e.message, e.transient);
    }
  }

  async function undoEntry(device: string, seq: number): Promise<Record<string, unknown>> {
    const fail = (error: string, retry = false) => ({ type: "undone", seq, ok: false, error, ...(retry ? { retry: true } : {}) });
    try {
      return await withLock(`${device}`, async () => {
        const info = await seqs.get(device, seq);
        if (!info) return fail("That entry is not known.");
        const standing = async () => {
          const record = await app.record(info.caseId);
          const cancelled = new Set(record.entries.flatMap((item) => (item.voids ? [item.voids] : [])));
          return info.ids.filter((id) => !cancelled.has(id) && record.entries.some((item) => item.id === id && !item.voids));
        };
        const live = await standing();
        if (live.length === 0) { log({ ev: "undo", device, seq, case: info.caseId, ok: true, already: true }); return { type: "undone", seq, ok: true }; }
        try { await app.voidIds(info.caseId, `Knob ${device}`, live); } catch (error) {
          // Cancelled by someone else between the read and the write: that is the wanted end state.
          if (error instanceof AppError && error.status === 409 && (await standing()).length === 0) return { type: "undone", seq, ok: true };
          throw error;
        }
        log({ ev: "undo", device, seq, case: info.caseId, ok: true });
        return { type: "undone", seq, ok: true };
      });
    } catch (error) {
      const e = error instanceof AppError ? error : new AppError("The entry could not be cancelled just now. Try again.", 0, true);
      log({ ev: "undo", device, seq, ok: false, status: e.status });
      return fail(e.message, e.transient);
    }
  }

  async function handle(socket: WebSocket, session: { device: string | null }, msg: Record<string, unknown>): Promise<void> {
    const send = (value: Record<string, unknown>) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(value)); };
    const device = session.device as string;
    const seqOk = typeof msg.seq === "number" && Number.isSafeInteger(msg.seq) && msg.seq >= 1;
    switch (msg.type) {
      case "cases": {
        try { const json = (await app.cases()) as { cases?: unknown } | null; send({ type: "cases", cases: json?.cases ?? [] }); } catch (error) { send({ type: "error", for: "cases", error: error instanceof AppError ? error.message : "The cases could not be read just now." }); }
        return;
      }
      case "menu": {
        if (typeof msg.caseId !== "string" || !CASE_ID.test(msg.caseId)) { send({ type: "error", for: "menu", error: "That case is not known." }); return; }
        try { send({ type: "menu", menu: await app.menu(msg.caseId) }); } catch (error) { send({ type: "error", for: "menu", error: error instanceof AppError ? error.message : "The menu could not be read just now." }); }
        return;
      }
      case "entry": {
        if (!seqOk) { send({ type: "error", error: refused }); return; }
        send(await addEntry(device, msg));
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

  function onConnection(socket: WebSocket, ip: string): void {
    const session = { device: null as string | null };
    const send = (value: Record<string, unknown>) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(value)); };
    const helloTimer = setTimeout(() => socket.close(4001, "hello needed"), HELLO_WITHIN_MS);
    let alive = true;
    const pinger = setInterval(() => { if (!alive) { socket.terminate(); return; } alive = false; try { socket.ping(); } catch { /* closing */ } }, 30000);
    socket.on("pong", () => { alive = true; });
    socket.on("close", () => { clearTimeout(helloTimer); clearInterval(pinger); });
    socket.on("error", () => { /* the close event follows */ });

    let chain: Promise<unknown> = Promise.resolve();
    socket.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) { socket.close(4003, "text only"); return; }
      let msg: unknown;
      try { msg = JSON.parse(data.toString("utf8")); } catch { send({ type: "error", error: "That message could not be read." }); return; }
      if (!isObject(msg) || typeof msg.type !== "string") { send({ type: "error", error: refused }); return; }
      if (session.device === null) {
        // The first message must be hello. Nothing else is read before it.
        if (msg.type !== "hello") { socket.close(4401, "refused"); return; }
        if (tooManyFailures(ip)) { socket.close(4401, "refused"); return; }
        const name = msg.device;
        const stored = typeof name === "string" && DEVICE_NAME.test(name) ? config.devices[name] : undefined;
        if (typeof name !== "string" || !tokenMatches(msg.token, stored)) { failures.set(ip, [...(failures.get(ip) ?? []), Date.now()]); log({ ev: "hello", ok: false }); socket.close(4401, "refused"); return; }
        clearTimeout(helloTimer);
        session.device = name;
        log({ ev: "hello", device: name, ok: true, fw: typeof msg.fw === "string" ? msg.fw.slice(0, 32) : undefined });
        send({ type: "welcome", now: now().toISOString() });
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
      chain = chain.then(() => handle(socket, session, msg as Record<string, unknown>)).catch(() => send({ type: "error", error: "That could not be done just now. Try again." }));
    });
  }

  return {
    async start() {
      if (!config.tls && !(config.plainWs && isLoopback(config.host))) throw new Error("Plain ws is for local tests only: it must bind a loopback address.");
      if (config.tls) {
        server = createHttps({ cert: readFileSync(config.tls.certFile), key: readFileSync(config.tls.keyFile), minVersion: "TLSv1.2" }, (_req, res) => { res.statusCode = 404; res.end(); });
      } else {
        server = createHttp((_req, res) => { res.statusCode = 404; res.end(); });
      }
      wss = new WebSocketServer({ server, maxPayload: MAX_FRAME });
      wss.on("connection", (socket, req) => onConnection(socket, req.socket.remoteAddress ?? "unknown"));
      await new Promise<void>((resolve, reject) => { server!.once("error", reject); server!.listen(config.port, config.host, () => resolve()); });
      return { port: (server.address() as AddressInfo).port };
    },
    async stop() {
      for (const client of wss?.clients ?? []) client.terminate();
      await new Promise<void>((resolve) => (wss ? wss.close(() => resolve()) : resolve()));
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    },
  };
}
