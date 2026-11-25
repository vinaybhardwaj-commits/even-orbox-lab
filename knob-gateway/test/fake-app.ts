// A fake of the app's anaesthesia-record API: the same routes and error lines as the real route for the calls the gateway makes.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";

type Entry = { id: string; t: string; group: string; entry: string; made_at: string; by: string; from?: string; voids?: string; [k: string]: unknown };
export type FakeApp = {
  url: string;
  entries: (caseId: string) => Entry[];
  posts: Record<string, unknown>[];
  gets: string[];
  setDown(down: boolean): void;
  /** Every reply waits this long (ms). */
  setDelay(ms: number): void;
  voidDirect(caseId: string, id: string): void;
  close(): Promise<void>;
};

export async function startFakeApp(cases: { id: string; label: string }[]): Promise<FakeApp> {
  const records = new Map<string, Entry[]>();
  const posts: Record<string, unknown>[] = [];
  const gets: string[] = [];
  let down = false;
  let delay = 0;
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
          const raw = (body.entries !== undefined ? body.entries : [body.entry]) as Record<string, unknown>[];
          const made = raw.map((r) => {
            if (!r || typeof r.group !== "string" || typeof r.entry !== "string") throw new Error("bad");
            if (!Number.isFinite(Date.parse(String(r.t)))) throw new Error("bad time");
            const { from, ...rest } = r;
            return { ...rest, ...(typeof from === "string" ? { from: from.slice(0, 60) } : {}), id: id(), made_at: new Date().toISOString(), by } as Entry;
          });
          records.set(c, [...list, ...made]);
          send(200, { record: { entries: records.get(c) }, ids: made.map((m) => m.id) });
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
      } catch { send(400, { error: "That request could not be read." }); } });
      return;
    }
    send(405, { error: "No." });
  };
  const server: Server = createServer((req, res) => { if (delay > 0) setTimeout(() => handle(req, res), delay); else handle(req, res); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    entries: (c) => records.get(c) ?? [],
    posts, gets,
    setDown: (value) => { down = value; },
    setDelay: (ms) => { delay = ms; },
    voidDirect(c, target) {
      const list = records.get(c) ?? [];
      const hit = list.find((e) => e.id === target)!;
      records.set(c, [...list, { id: id(), t: hit.t, group: hit.group, entry: hit.entry, made_at: new Date().toISOString(), by: "Other", voids: target }]);
    },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
