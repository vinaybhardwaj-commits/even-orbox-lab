// A fake of the app's anaesthesia-record API: the same routes and error lines as the real route for the calls the gateway makes.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { cleanEntry } from "../vendor/app-model.js";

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
  /** The active case of an OT (null: none), as the app's active route keeps it. */
  setActive(ot: string, caseId: string | null): void;
  /** An add is refused with 409 and this line (as the app does for a case that is not active for the knob). */
  setAddRefusal(error: string | null): void;
  setDown(down: boolean): void;
  /** Every reply waits this long (ms). */
  setDelay(ms: number): void;
  /** The record of a case is emptied, as "Start over" does (the old one is kept aside by the real app). */
  wipe(caseId: string): void;
  /** "none": normal. "no-ids": an add is stored but the reply holds no ids. "hang": an add is stored and never answered. */
  setAddMode(mode: "none" | "no-ids" | "hang"): void;
  voidDirect(caseId: string, id: string): void;
  close(): Promise<void>;
};

export async function startFakeApp(cases: { id: string; label: string }[]): Promise<FakeApp> {
  const records = new Map<string, Entry[]>();
  const active = new Map<string, string | null>();
  const posts: Record<string, unknown>[] = [];
  const gets: string[] = [];
  const cursors: FakeApp["cursors"] = [];
  let cursorStatus = 200;
  let cursorHold = 0;
  let down = false;
  let addRefusal: string | null = null;
  let delay = 0;
  let addMode: "none" | "no-ids" | "hang" = "none";
  const id = () => randomBytes(4).toString("hex");
  const known = (c: string) => cases.some((item) => item.id === c);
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
        send(200, { v: 1, vocab_version: "test", caseId: c, case: { label: cases.find((x) => x.id === c)?.label }, offsets: [0, 2, 5, 10], home: [{ kind: "last" }, { kind: "case" }] });
        return;
      }
      if (url.pathname === "/api/anaes-record") {
        const c = url.searchParams.get("caseId") ?? "";
        if (!c) { send(400, { error: "Give the case to read." }); return; }
        if (!known(c)) { send(404, { error: "That case is not known." }); return; }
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
          if (addRefusal) { send(409, { error: addRefusal }); return; }
          const raw = (body.entries !== undefined ? body.entries : [body.entry]) as Record<string, unknown>[];
          // The app's own cleaning (the real cleanEntry, bundled from src/lib/anaes-record/model.ts), as the real route applies it.
          const made = raw.map((r) => ({ ...cleanEntry(r), id: id(), made_at: new Date().toISOString(), by }) as Entry);
          records.set(c, [...list, ...made]);
          if (addMode === "hang") return;
          send(200, { record: { entries: records.get(c) }, ids: addMode === "no-ids" ? [] : made.map((m) => m.id) });
          return;
        }
        if (body.action === "void") {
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
    setActive: (ot, caseId) => { active.set(ot, caseId); },
    setAddRefusal: (error) => { addRefusal = error; },
    setDown: (value) => { down = value; },
    setDelay: (ms) => { delay = ms; },
    wipe: (c) => { records.set(c, []); },
    setAddMode: (mode) => { addMode = mode; },
    voidDirect(c, target) {
      const list = records.get(c) ?? [];
      const hit = list.find((e) => e.id === target)!;
      records.set(c, [...list, { id: id(), t: hit.t, group: hit.group, entry: hit.entry, made_at: new Date().toISOString(), by: "Other", voids: target }]);
    },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
