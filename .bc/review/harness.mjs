// Starts the BUILT app (next start) and the gateway as child processes on 127.0.0.1 with temporary dirs. Ports 47xxx only. Every child is stopped by its own PID.
// Needs: `npx next build --webpack` in the root and `npm run build` in knob-gateway. The version before the change for the comparisons: OLD_APP and OLD_GW (built copies).
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
export const REPO = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
/** NEW_APP / NEW_GW point the same tests at another built copy (for example one with a fix). */
export const NEW_APP = process.env.NEW_APP ?? REPO, NEW_GW = process.env.NEW_GW ?? join(REPO, "knob-gateway");
export const OLD_APP = process.env.OLD_APP ?? "/tmp/rv-old", OLD_GW = process.env.OLD_GW ?? "/tmp/rv-old-gw/knob-gateway";
const { WebSocket } = createRequire(join(REPO, "knob-gateway/package.json"))("ws");
export const X = "sim-lap-chole", Y = "track-a", OT = "OT3", DEV = "k1", TOKEN = "review-token-not-secret";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const tmp = (name) => mkdtempSync(join(tmpdir(), `rv-${name}-`));
const children = new Set();
process.on("exit", () => { for (const c of children) try { process.kill(c.pid, "SIGKILL"); } catch { /* gone */ } });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(1));
function track(child) { children.add(child); child.on("exit", () => children.delete(child)); return child; }
const cleanEnv = () => { const e = { ...process.env }; for (const k of Object.keys(e)) if (k.startsWith("ORBOX_") || k.startsWith("KNOB_")) delete e[k]; return e; };
export async function startApp({ dir = NEW_APP, port, store, env = {}, preload } = {}) {
  const args = [...(preload ? ["--require", preload] : []), join(dir, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)];
  const child = track(spawn(process.execPath, args, { cwd: dir, env: { ...cleanEnv(), NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", ORBOX_KNOBS: JSON.stringify({ OT3: DEV, OT1: "k2" }), ORBOX_TABLETS: JSON.stringify({ OT3: "tab1" }), ...(store ? { ORBOX_NOTE_STORE_DIR: store } : {}), ...env }, stdio: ["ignore", "pipe", "pipe"] }));
  let out = ""; child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
  const url = `http://127.0.0.1:${port}`;
  const wait = async () => { for (let i = 0; i < 300; i++) { try { const r = await fetch(`${url}/api/anaes-record/cases`); if (r.ok) return; } catch { /* not yet */ } await sleep(100); } throw new Error(`app did not start: ${out}`); };
  await wait();
  return { child, url, port, store, wait, log: () => out, stop: () => new Promise((r) => { child.on("exit", r); try { process.kill(child.pid, "SIGKILL"); } catch { r(); } }) };
}
export async function startGw({ dir = NEW_GW, port, appUrl, state = tmp("gwstate"), rate = 100, timeoutMs, preload, env = {} } = {}) {
  const cfgDir = tmp("gwcfg"), cfg = join(cfgDir, "config.json");
  const tokenHash = `sha256:${createHash("sha256").update(TOKEN).digest("hex")}`;
  writeFileSync(cfg, JSON.stringify({ listen: { host: "127.0.0.1", port }, plain_ws: true, app_base_url: appUrl, state_dir: state, max_messages_per_second: rate, devices: { [DEV]: { tokenHash, ot: OT }, k2: { tokenHash, ot: "OT1" } } }));
  let entry = join(dir, "dist/src/main.js");
  if (timeoutMs) { // the same gateway with a shorter app timeout (main.js has no setting for it)
    entry = join(cfgDir, "main-timeout.mjs");
    writeFileSync(entry, `import { loadConfig } from ${JSON.stringify(join(dir, "dist/src/config.js"))}; import { createGateway } from ${JSON.stringify(join(dir, "dist/src/gateway.js"))};\nconst c = loadConfig(process.env.KNOB_GATEWAY_CONFIG); const g = createGateway(c, { appTimeoutMs: ${timeoutMs} }); const { port } = await g.start(); process.stdout.write(JSON.stringify({ ev: "listening", port }) + "\\n");`);
  }
  let child, out = "";
  for (let n = 0; n < 8; n++) { // a port of the range can be taken for a moment by an outgoing connection of another program
    out = ""; child = track(spawn(process.execPath, [...(preload ? ["--require", preload] : []), entry], { cwd: dir, env: { ...cleanEnv(), KNOB_GATEWAY_CONFIG: cfg, ...env }, stdio: ["ignore", "pipe", "pipe"] }));
    child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
    for (let i = 0; i < 100 && !out.includes("listening") && child.exitCode === null; i++) await sleep(50);
    if (out.includes("listening")) break; await sleep(700);
  }
  if (!out.includes("listening")) throw new Error(`gateway did not start: ${out}`);
  return { child, port, state, log: () => out, stop: () => new Promise((r) => { child.on("exit", r); try { process.kill(child.pid, "SIGKILL"); } catch { r(); } }) };
}
/** A knob: hello, then frames kept in order. */
export class Knob {
  static async link(port, device = DEV) {
    const k = new Knob(); k.frames = []; k.waiters = []; k.closed = false;
    k.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    k.ws.on("message", (d) => { k.frames.push(JSON.parse(d.toString())); k.waiters.splice(0).forEach((w) => w()); });
    k.ws.on("close", () => { k.closed = true; k.waiters.splice(0).forEach((w) => w()); }); k.ws.on("error", () => { k.closed = true; k.waiters.splice(0).forEach((w) => w()); });
    await new Promise((r, j) => { k.ws.once("open", r); k.ws.once("error", j); });
    k.send({ type: "hello", device, token: TOKEN, fw: "review" });
    await k.next((f) => f.type === "welcome");
    return k;
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  async next(match, ms = 45000) {
    const end = Date.now() + ms;
    for (;;) {
      const i = this.frames.findIndex(match); if (i >= 0) return this.frames.splice(i, 1)[0];
      if (this.closed) throw new Error("closed"); if (Date.now() > end) throw new Error("no frame in time");
      await new Promise((r) => { const t = setTimeout(r, Math.max(1, end - Date.now())); this.waiters.push(() => { clearTimeout(t); r(); }); });
    }
  }
  async ask(m, type, ms) { this.send(m); return this.next((f) => f.type === type && f.seq === m.seq, ms); }
  close() { try { this.ws.close(); } catch { /* closing */ } }
}
export const http = async (url, path, body, headers = {}) => {
  const r = await fetch(url + path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  let json = null; try { json = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, body: json, error: json?.error };
};
export const REC = "/api/anaes-record";
export const setActive = (url, caseId, ot = OT) => http(url, `${REC}/active`, { ot, caseId });
export const getActive = async (url, ot = OT) => (await http(url, `${REC}/active?ot=${ot}`)).body?.caseId;
export const record = async (url, caseId) => (await http(url, `${REC}?caseId=${caseId}`)).body?.record;
export const EV = { group: "event", entry: "induction" };
export const iso = (ms) => new Date(ms).toISOString();
/** A knob add as the gateway sends it. */
export const addBody = (caseId, seq, { t = Date.now(), made, ot = OT, dev = DEV, entry = EV } = {}) => ({ caseId, action: "add", by: `Knob ${dev}`, ot, ...(made !== undefined ? { made: typeof made === "number" ? iso(made) : made } : {}), entry: { ...entry, t: typeof t === "number" ? iso(t) : t, from: `knob:${dev}:${seq}` } });
export const add = (url, body, headers) => http(url, REC, body, headers);
export const write = (url, caseId, body) => http(url, REC, { caseId, by: "Review", ...body });
export const history = (store) => { const f = join(store, "knob-active-audit.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []; };
export const recordFiles = (store) => readdirSync(store).filter((f) => f.startsWith("anaes-record-"));
/** Everything the record needs before it can be signed (no clinical content). */
export async function prepareSign(url, caseId) {
  const now = Date.now(); const ago = (m) => ({ t: iso(now - m * 60000), source: "review" });
  const need = async (b) => { const r = await write(url, caseId, b); if (r.status !== 200) throw new Error(`${b.action} ${b.card ?? b.part}: ${r.status} ${r.error}`); };
  await need({ action: "setup", card: "technique", data: { techniques: ["spinal"] } });
  await need({ action: "setup", card: "airway", data: {} });
  await need({ action: "closeout", part: "times", data: { anaes_start: ago(40), surgery_start: ago(30), surgery_end: ago(20), anaes_end: ago(10) } });
  await need({ action: "closeout", part: "totals", data: Object.fromEntries(["crystalloid", "red_cells", "plasma", "platelets", "urine", "loss"].map((k) => [k, { measured: false, source: "review" }])) });
  await need({ action: "closeout", part: "transfer", data: { to: "Recovery", t: iso(now) } });
}
export const SIGNER = "Dr Zz Signer";
export const sign = (url, caseId) => write(url, caseId, { action: "sign", name: SIGNER });
export const reopen = (url, caseId) => write(url, caseId, { action: "reopen" });
export const rnd = (n) => randomBytes(4).readUInt32LE() % n;
let failed = 0;
export const check = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail !== undefined && !ok ? ` :: ${JSON.stringify(detail)}` : ""}`); return ok; };
export const done = () => { console.log(failed ? `\n${failed} FAILED` : "\nall ok"); process.exit(failed ? 1 : 0); };
