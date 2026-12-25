// A fake of the app's anaesthesia-record API: the same routes and error lines as the real route for the calls the gateway makes.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { cleanEntry, thingOf, wasActive, type Change } from "../vendor/app-model.js";

type Entry = { id: string; t: string; group: string; entry: string; made_at: string; by: string; from?: string; voids?: string; [k: string]: unknown };
export type FakeApp = {
  url: string;
  entries: (caseId: string) => Entry[];
  posts: Record<string, unknown>[];
  gets: string[];
  /** Cursor POSTs received, with the headers that matter. */
  cursors: { body: Record<string, unknown>; headers: Record<string, string | undefined> }[];
  /** The status the cursor route answers with (200 by default) and how long it holds each answer (ms). */
  setCursorReply(status: number, holdMs?: number): void;
  /** The active case of an OT (null: none), as the app's active route keeps it, changed at `at` (ms; now by default). Unlike the app, one case may stay active in two OTs. */
  setActive(ot: string, caseId: string | null, at?: number): void;
  /** The record of a case is signed, or reopened. */
  sign(caseId: string, signed?: boolean): void;
  /** An add is refused with this line and status (whatever the case and the time). */
  setAddRefusal(error: string | null, status?: number): void;
  setDown(down: boolean): void;
  /** Whether the menu answer says `late: true` (it does by default, as the app). */
  setLate(value: boolean): void;
  /** Every reply waits this long (ms). */
  setDelay(ms: number): void;
  /** The record of a case is emptied, as "Start over" does (the old one is kept aside by the real app). */
  wipe(caseId: string): void;
  /** "none": normal. "no-ids": an add is stored but the reply holds no ids. "hang": an add is stored and never answered. A refused add is answered as usual.
   *  "stored-by-another-send": an earlier, slow send of the same entry is stored just before this one is judged, so this one is refused as already in the record (or, with `signed`, as signed since).
   *  "number-taken": ANOTHER entry under the same `from` is stored just before this one is judged, so this one is refused. */
  setAddMode(mode: "none" | "no-ids" | "hang" | "stored-by-another-send" | "number-taken", signed?: boolean): void;
  /** After the next add, the record of a case cannot be read (500) while this is true. */
  setUnreadableAfterAdd(value: boolean): void;
  voidDirect(caseId: string, id: string): void;
  close(): Promise<void>;
};

/** The largest of the knob's time choices (OFFSETS_MIN): without `made`, the press was between `t` and `t` + this. */
const MAX_OFFSET_MS = 10 * 60000;

export async function startFakeApp(cases: { id: string; label: string }[]): Promise<FakeApp> {
  const records = new Map<string, Entry[]>();
  const active = new Map<string, string | null>();
  const history: Change[] = [];
  const signed = new Set<string>();
  const posts: Record<string, unknown>[] = [];
  const gets: string[] = [];
  const cursors: FakeApp["cursors"] = [];
  let cursorStatus = 200;
  let cursorHold = 0;
  let down = false;
  let late = true;
  let addRefusal: { error: string; status: number } | null = null;
  let delay = 0;
  let addMode: "none" | "no-ids" | "hang" | "stored-by-another-send" | "number-taken" = "none";
  let signedAfter = false;
  let unreadableAfterAdd = false;
  let unreadable = false;
  const id = () => randomBytes(4).toString("hex");
  const known = (c: string) => cases.some((item) => item.id === c);
  /** The app's own rule (the real wasActive, bundled from src/lib/knob/late-rule.ts): was `c` the active case of `ot` when the press, somewhere from `earliest` to `latest`, happened? */
  const madeWhileActive = (ot: string, c: string, earliest: number, latest: number): boolean =>
    wasActive(history.filter((line) => line.ot === ot), c, active.get(ot) === c, earliest, latest, Date.now());
  const standing = (list: Entry[]) => { const cancelled = new Set(list.flatMap((e) => (e.voids ? [e.voids] : []))); return list.filter((e) => !e.voids && !cancelled.has(e.id)); };

  const handle = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
    if (down) { req.socket.destroy(); return; }
    const url = new URL(req.url ?? "/", "http://x");
    const send = (status: number, body: unknown) => { res.statusCode = status; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); };
    if (req.method === "GET") {
      gets.push(url.pathname + url.search);
      if (url.pathname === "/api/anaes-record/cases") { send(200, { cases }); return; }
      if (url.pathname === "/api/anaes-record/active") {
        const ot = url.searchParams.get("ot") ?? "";
        if (!ot) { send(400, { error: "Give the OT to read." }); return; }
        send(200, { ot, caseId: active.get(ot) ?? null });
        return;
      }
      if (url.pathname === "/api/anaes-record/knob-menu") {
        const c = url.searchParams.get("caseId") ?? "";
        if (!known(c)) { send(404, { error: "That case is not known." }); return; }
        send(200, { v: 1, vocab_version: "test", caseId: c, case: { label: cases.find((x) => x.id === c)?.label }, offsets: [0, 2, 5, 10], home: [{ kind: "last" }, { kind: "case" }], ...(late ? { late: true } : {}) });
        return;
      }
      if (url.pathname === "/api/anaes-record") {
        const c = url.searchParams.get("caseId") ?? "";
        if (!c) { send(400, { error: "Give the case to read." }); return; }
        if (!known(c)) { send(404, { error: "That case is not known." }); return; }
        if (unreadable) { send(500, { error: "The record could not be saved just now. Please try again." }); return; }
        send(200, { record: { entries: records.get(c) ?? [] }, now: new Date().toISOString() });
        return;
      }
      send(404, { error: "Not found." });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/anaes-record/knob-cursor") {
      let text = "";
      req.on("data", (chunk) => { text += chunk; });
      req.on("end", () => {
        cursors.push({ body: JSON.parse(text) as Record<string, unknown>, headers: { host: req.headers.host, "content-type": req.headers["content-type"], origin: req.headers.origin } });
        setTimeout(() => send(cursorStatus, cursorStatus < 400 ? { ok: true } : { error: "No." }), cursorHold);
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/anaes-record") {
      let text = "";
      req.on("data", (chunk) => { text += chunk; });
      req.on("end", () => { try {
        const body = JSON.parse(text) as Record<string, unknown>;
        posts.push(body);
        const c = String(body.caseId ?? "");
        if (!known(c)) { send(404, { error: "That case is not known." }); return; }
        const list = records.get(c) ?? [];
        const by = typeof body.by === "string" ? body.by.trim().slice(0, 40) : "Unknown device";
        if (body.action === "add") {
          if (addRefusal) { send(addRefusal.status, { error: addRefusal.error }); return; }
          const raw = (body.entries !== undefined ? body.entries : [body.entry]) as Record<string, unknown>[];
          // The knob add as the route checks it, in its order: the OT, the press while the case was active, the signature, the same entry twice.
          const ot = typeof body.ot === "string" ? body.ot : "";
          if (!ot) { send(409, { error: "case_closed" }); return; }
          let press: number | null = null;
          if (body.made !== undefined) {
            press = typeof body.made === "string" && body.made.length <= 40 ? Date.parse(body.made) : NaN;
            if (!Number.isFinite(press)) { send(400, { error: "The entry has no time." }); return; }
          }
          const passes = (r: Record<string, unknown>) => { const t = Date.parse(String(r.t)); return press === null ? madeWhileActive(ot, c, t, t + MAX_OFFSET_MS) : madeWhileActive(ot, c, press, press); };
          if (!raw.every(passes)) { send(409, { error: "case_closed" }); return; }
          if (signed.has(c)) { send(409, { error: "record_signed" }); return; }
          const seen = new Set(list.flatMap((e) => (e.from ? [e.from] : [])));
          const inRequest = new Set<string>();
          for (const r of raw) {
            if (typeof r.from !== "string") continue;
            if (seen.has(r.from) || inRequest.has(thingOf(r.from, r))) { send(409, { error: "That knob entry is already in the record." }); return; }
            inRequest.add(thingOf(r.from, r));
          }
          // The app's own cleaning (the real cleanEntry, bundled from src/lib/anaes-record/model.ts), as the real route applies it.
          const made = raw.map((r) => ({ ...cleanEntry(r), id: id(), made_at: new Date().toISOString(), by }) as Entry);
          records.set(c, [...list, ...made]);
          if (unreadableAfterAdd) unreadable = true;
          if (addMode === "hang") return;
          if (addMode === "stored-by-another-send") { if (signedAfter) signed.add(c); send(409, { error: signedAfter ? "record_signed" : "That knob entry is already in the record." }); return; }
          if (addMode === "number-taken") { records.set(c, [...list, ...made.map((m) => ({ ...m, name: "another drug" }))]); send(409, { error: "That knob entry is already in the record." }); return; }
          send(200, { record: { entries: records.get(c) }, ids: addMode === "no-ids" ? [] : made.map((m) => m.id) });
          return;
        }
        if (body.action === "void") {
          if (signed.has(c)) { send(409, { error: "The record was signed by Dr Signer. Reopen it to change it." }); return; }
          const ids = (body.ids ?? [body.id]) as string[];
          const live = standing(list);
          const cancels: Entry[] = [];
          for (const target of ids) {
            const hit = list.find((e) => e.id === target);
            if (!hit || hit.voids) { send(404, { error: "That entry is not in the record." }); return; }
            if (!live.some((e) => e.id === target)) { send(409, { error: "That entry is already cancelled." }); return; }
            cancels.push({ id: id(), t: hit.t, group: hit.group, entry: hit.entry, made_at: new Date().toISOString(), by, voids: hit.id });
          }
          records.set(c, [...list, ...cancels]);
          send(200, { record: { entries: records.get(c) }, ids: cancels.map((x) => x.id) });
          return;
        }
        // Anything else would be written by the real route; the tests assert none of it ever arrives.
        send(200, { record: { entries: list }, ids: [] });
      } catch (error) { send((error as { status?: number }).status ?? 400, { error: error instanceof Error ? error.message : "That request could not be read." }); } });
      return;
    }
    send(405, { error: "No." });
  };
  const server: Server = createServer((req, res) => { if (delay > 0) setTimeout(() => handle(req, res), delay); else handle(req, res); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    entries: (c) => records.get(c) ?? [],
    posts, gets, cursors,
    setCursorReply: (status, holdMs = 0) => { cursorStatus = status; cursorHold = holdMs; },
    setActive: (ot, caseId, at = Date.now()) => {
      const old = active.get(ot) ?? null;
      if (old !== caseId) history.push({ ot, old, new: caseId, at });
      active.set(ot, caseId);
    },
    sign: (c, value = true) => { if (value) signed.add(c); else signed.delete(c); },
    setAddRefusal: (error, status = 409) => { addRefusal = error === null ? null : { error, status }; },
    setDown: (value) => { down = value; },
    setLate: (value) => { late = value; },
    setDelay: (ms) => { delay = ms; },
    wipe: (c) => { records.set(c, []); },
    setAddMode: (mode, signed = false) => { addMode = mode; signedAfter = signed; },
    setUnreadableAfterAdd: (value) => { unreadableAfterAdd = value; if (!value) unreadable = false; },
    voidDirect(c, target) {
      const list = records.get(c) ?? [];
      const hit = list.find((e) => e.id === target)!;
      records.set(c, [...list, { id: id(), t: hit.t, group: hit.group, entry: hit.entry, made_at: new Date().toISOString(), by: "Other", voids: target }]);
    },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
