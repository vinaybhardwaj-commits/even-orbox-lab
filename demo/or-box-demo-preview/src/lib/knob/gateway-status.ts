import { readFileSync } from "node:fs";
import https from "node:https";

// Whether a knob is linked to the gateway now, read server side from the gateway's status endpoint (the browser never talks to the gateway).
// Env: ORBOX_KNOB_GW_STATUS (an https: URL) and ORBOX_KNOB_GW_CA (path of the CA cert that signed the gateway). Anything wrong reads as null.

export type GatewayDevice = { linked: boolean; lastSeenAt: string | null };
export type StatusFetcher = (url: string, ca: string) => Promise<string>;

const TIMEOUT_MS = 1500;
const MAX_BODY = 16 * 1024;
const CACHE_MS = 2000;

/** The real fetch: node:https with the given CA, no redirects (any status but 200 fails), 1500 ms in all, body capped at 16 KB. */
export const httpsFetch: StatusFetcher = (url, ca) => new Promise<string>((resolve, reject) => {
  let done = false;
  const end = (err: Error | null, body = "") => { if (done) return; done = true; clearTimeout(timer); if (err) { req.destroy(); reject(err); } else resolve(body); };
  const req = https.get(url, { ca, timeout: TIMEOUT_MS, headers: { accept: "application/json" } }, (res) => {
    if (res.statusCode !== 200) { res.resume(); return end(new Error("status")); }
    const chunks: Buffer[] = [];
    let size = 0;
    res.on("data", (chunk: Buffer) => { size += chunk.length; if (size > MAX_BODY) return end(new Error("size")); chunks.push(chunk); });
    res.on("end", () => end(null, Buffer.concat(chunks).toString("utf8")));
    res.on("error", (e) => end(e));
  });
  const timer = setTimeout(() => end(new Error("timeout")), TIMEOUT_MS);
  req.on("timeout", () => end(new Error("timeout")));
  req.on("error", (e) => end(e));
});

const caCache = new Map<string, string | null>();
function readCa(path: string): string | null {
  if (!path) return null;
  if (!caCache.has(path)) { try { caCache.set(path, readFileSync(path, "utf8")); } catch { caCache.set(path, null); } }
  return caCache.get(path) ?? null;
}

type Devices = Record<string, unknown>;
let cache: { key: string; at: number; devices: Devices | null } | null = null;
let inflight: { key: string; promise: Promise<Devices | null> } | null = null;

/** Drops the 2 s cache and the CA read (for tests). */
export function resetGatewayStatus(): void { cache = null; inflight = null; caCache.clear(); }

function parse(body: string): Devices | null {
  try {
    const value = JSON.parse(body) as { devices?: unknown };
    const devices = value?.devices;
    return devices && typeof devices === "object" && !Array.isArray(devices) ? (devices as Devices) : null;
  } catch { return null; }
}

async function load(url: string, caPath: string, fetcher: StatusFetcher): Promise<Devices | null> {
  // No CA path, or a CA file that cannot be read: never fall back to the system roots (or NODE_EXTRA_CA_CERTS).
  const ca = readCa(caPath);
  if (!ca) return null;
  try { return parse(await fetcher(url, ca)); } catch { return null; }
}

/** { linked, lastSeenAt } of one device, or null (env unset, not https, unreachable, bad TLS, bad JSON, device absent). Never throws, never logs the body.
 *  The parsed answer is kept 2 s so several open pages do not each reach the gateway. `fetcher` and `now` are injectable for tests. */
export async function gatewayDevice(device: string, fetcher: StatusFetcher = httpsFetch, now: () => number = Date.now): Promise<GatewayDevice | null> {
  try {
    const url = process.env.ORBOX_KNOB_GW_STATUS?.trim() ?? "";
    let parsed: URL;
    try { parsed = new URL(url); } catch { return null; }
    if (parsed.protocol !== "https:") return null;
    const caPath = process.env.ORBOX_KNOB_GW_CA?.trim() ?? "";
    const key = `${url}\n${caPath}`;
    let devices: Devices | null;
    if (cache && cache.key === key && now() - cache.at < CACHE_MS && now() >= cache.at) devices = cache.devices;
    else {
      if (!inflight || inflight.key !== key) {
        const promise = load(url, caPath, fetcher);
        inflight = { key, promise };
        void promise.then(() => { if (inflight?.promise === promise) inflight = null; });
      }
      const mine = inflight;
      devices = await mine.promise;
      cache = { key, at: now(), devices };
    }
    if (!devices || !Object.prototype.hasOwnProperty.call(devices, device)) return null;
    const row = devices[device] as { linked?: unknown; lastSeenAt?: unknown } | null;
    if (!row || typeof row !== "object" || typeof row.linked !== "boolean") return null;
    const seen = typeof row.lastSeenAt === "string" ? Date.parse(row.lastSeenAt) : NaN;
    return { linked: row.linked, lastSeenAt: Number.isFinite(seen) ? new Date(seen).toISOString() : null };
  } catch { return null; }
}
