import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import type { Config } from "../src/config.js";
import { createGateway, type Gateway } from "../src/gateway.js";
import { hashToken } from "../src/token.js";

export const CASES = [{ id: "case-a", label: "OT 1, facial trauma repair" }, { id: "case-b", label: "OT 2, knee arthroscopy" }];
export const TOKEN = "test-token-not-secret-1";
export const DEVICE = "knob-1";
/** The OT knob-1 is bound to (V ruled: knob1 = OT3). */
export const OT = "OT3";
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function plainConfig(appUrl: string, extra: Partial<Config> = {}): Config {
  return {
    host: "127.0.0.1", port: 0, tls: null, plainWs: true, appBaseUrl: appUrl,
    devices: { [DEVICE]: { tokenHash: hashToken(TOKEN), ot: OT }, "knob-2": { tokenHash: hashToken("other-token"), ot: "OT4" } },
    stateDir: mkdtempSync(join(tmpdir(), "knobgw-state-")), maxPerSecond: 50, ...extra,
  };
}

export async function startGateway(config: Config, log: Record<string, unknown>[] = [], appTimeoutMs?: number): Promise<{ gateway: Gateway; port: number }> {
  const gateway = createGateway(config, { log: (line) => log.push(line), appTimeoutMs, activePollMs: 100 });
  const { port } = await gateway.start();
  return { gateway, port };
}

/** A device as the tests see it: every frame it receives is kept in order. */
export class Device {
  frames: Record<string, unknown>[] = [];
  closed: { code: number } | null = null;
  private waiters: (() => void)[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => { this.frames.push(JSON.parse(data.toString())); this.waiters.splice(0).forEach((w) => w()); });
    ws.on("close", (code) => { this.closed = { code }; this.waiters.splice(0).forEach((w) => w()); });
  }
  static async connect(url: string, options: ConstructorParameters<typeof WebSocket>[2] = {}): Promise<Device> {
    const ws = new WebSocket(url, options);
    await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
    return new Device(ws);
  }
  send(message: unknown) { this.ws.send(JSON.stringify(message)); }
  /** Waits for the next frame after `from` (an index into `frames`) that matches. */
  async next(match: (f: Record<string, unknown>) => boolean, ms = 3000): Promise<Record<string, unknown>> {
    const end = Date.now() + ms;
    for (;;) {
      const i = this.frames.findIndex(match);
      if (i >= 0) return this.frames.splice(i, 1)[0]!;
      if (this.closed) throw new Error("closed");
      if (Date.now() > end) throw new Error(`timeout; frames: ${JSON.stringify(this.frames)}`);
      await new Promise<void>((resolve) => { this.waiters.push(resolve); setTimeout(resolve, 50); });
    }
  }
  async request(message: Record<string, unknown>, reply: string): Promise<Record<string, unknown>> { this.send(message); return this.next((f) => f.type === reply); }
  async waitClosed(ms = 3000): Promise<number> {
    const end = Date.now() + ms;
    while (!this.closed) { if (Date.now() > end) throw new Error("not closed"); await sleep(20); }
    return this.closed.code;
  }
  close() { this.ws.close(); }
}

export async function login(port: number, device = DEVICE, token = TOKEN): Promise<Device> {
  const d = await Device.connect(`ws://127.0.0.1:${port}`);
  d.send({ type: "hello", device, token, fw: "test" });
  await d.next((f) => f.type === "welcome");
  return d;
}

export const body = (n = 1) => ({ entry: { group: "drug", entry: "opioid", name: "Test drug", dose: 50 * n, unit: "mcg", mode: "bolus" } });

/** Test CA and server certificate in knob-gateway/.test-certs (git-ignored), made with openssl on first use. */
export function testCerts() {
  const dir = fileURLToPath(new URL("../../.test-certs/", import.meta.url));
  const f = (name: string) => join(dir, name);
  if (!existsSync(f("server.crt"))) {
    mkdirSync(dir, { recursive: true });
    const run = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
    for (const ca of ["ca", "other-ca"]) {
      run("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", `${ca}.key`, "-out", `${ca}.crt`, "-days", "30", "-subj", `/CN=Knob Test ${ca}`);
    }
    run("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=localhost");
    execFileSync("sh", ["-c", `printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\\nbasicConstraints=CA:FALSE\\n' > ext.cnf`], { cwd: dir });
    run("x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", "server.crt", "-days", "30", "-extfile", "ext.cnf");
  }
  return { cert: f("server.crt"), key: f("server.key"), ca: f("ca.crt"), otherCa: f("other-ca.crt") };
}
