#!/usr/bin/env node
// Serial bridge for home testing: relays the knob's protocol frames between USB serial and the gateway over wss (own CA) or ws (loopback only).
//   device -> bridge: ">>{json}" lines.   bridge -> device: "@@bridge" (every 2 s), "@@f <chunk>" lines + "@@end" (one frame), "@@closed <code>".
// The token only ever travels device -> gateway; this script never prints a frame body (types and seq numbers only).
// usage: tools/logger_guard.sh node tools/bridge.mjs --gw wss://192.168.1.23:43150 --ca ~/.config/knob-gateway/certs/ca.crt
//        stdin commands: "!gw down", "!gw up", "!quit"; any other line is sent to the device as a console command.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { Port, sleep } from "./serial.mjs";
import { holdLogger } from "./logger.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const WebSocket = createRequire(import.meta.url)("ws");

export class Bridge extends EventEmitter {
  /** relay=false: a plain serial session (Wi-Fi mode tests): no "@@bridge" presence, no gateway. */
  constructor({ gw, ca, tokenFile, port = "/dev/ttyACM0", relay = true } = {}) {
    super();
    if (relay && !tokenFile) throw new Error("the bridge needs --token-file: it adds the token to hello itself");
    this.tokenFile = tokenFile;
    this.gw = gw; this.ca = ca ? fs.readFileSync(ca) : undefined; this.relay = relay; this.down = false; this.ws = null; this.queue = Promise.resolve();
    this.port = new Port(port);
    this.port.on("line", (l) => this.onLine(l));
    if (relay) { this.port.write("@@bridge"); this.timer = setInterval(() => this.port.write("@@bridge"), 1000); }
    this.log(`bridge up, gateway ${gw ?? "none"}${relay ? "" : " (relay off)"}`);
  }
  log(s) { this.emit("bridge", s); }
  cmd(line) { this.port.write(line); }
  gwDown() { this.down = true; this.closeWs("test: gateway down"); this.log("gateway down (hello refused)"); }
  gwUp() { this.down = false; this.log("gateway up"); }
  closeWs(why) { if (this.ws) { try { this.ws.close(); } catch {} this.ws = null; this.port.write(`@@closed ${why}`); } }
  onLine(l) {
    if (l.startsWith(">>")) { this.onFrame(l.slice(2)); return; }
    if (/^BOOT knob-fw/.test(l)) { if (this.ws) { try { this.ws.terminate(); } catch {} this.ws = null; } this.log("device restarted: gateway session dropped"); }
    this.emit("line", l);
  }
  onFrame(text) {
    if (!this.relay) return;
    let msg; try { msg = JSON.parse(text); } catch { this.log("bad frame from the device"); return; }
    const tag = msg.type + (msg.seq !== undefined ? `#${msg.seq}` : "");
    if (msg.type === "hello") {
      if (this.down) { this.log("hello ignored (gateway down)"); return; }
      if (this.ws) { try { this.ws.terminate(); } catch {} this.ws = null; }
      const ws = new WebSocket(this.gw, this.ca ? { ca: this.ca } : {});
      this.ws = ws;
      // The knob's hello carries no token: it is read from the token file here and goes straight into the TLS connection.
      let hello;
      try { hello = JSON.stringify({ ...msg, token: fs.readFileSync(this.tokenFile, "utf8").trim() }); } catch { this.log("token file unreadable: hello not sent"); return; }
      ws.on("open", () => { ws.send(hello); this.log("-> gateway hello (token added by the bridge)"); });
      ws.on("message", (d) => this.toDevice(d.toString()));
      ws.on("close", (code) => { if (this.ws === ws) { this.ws = null; this.port.write(`@@closed ${code}`); this.log(`gateway closed (${code})`); } });
      ws.on("error", (e) => { this.log(`gateway error: ${e.code ?? e.message}`); });
      return;
    }
    if (!this.ws || this.ws.readyState !== 1) { this.log(`-> ${tag} dropped (no gateway session)`); this.port.write("@@closed nolink"); return; }
    this.ws.send(text);
    this.log(`-> gateway ${tag}`);
  }
  toDevice(text) {
    let tag = "?"; try { const m = JSON.parse(text); tag = m.type + (m.seq !== undefined ? `#${m.seq}` : "") + (m.ok === false ? " ok:false" : ""); } catch {}
    this.log(`<- gateway ${tag} (${text.length} bytes)`);
    this.queue = this.queue.then(async () => {
      for (let i = 0; i < text.length; i += 180) { this.port.write("@@f " + text.slice(i, i + 180)); await sleep(12); }
      this.port.write("@@end");
    });
  }
  async close() { clearInterval(this.timer); if (this.ws) try { this.ws.terminate(); } catch {} await sleep(100); this.port.close(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const expand = (p) => p && p.replace(/^~(?=\/)/, process.env.HOME);
  const gw = opt("--gw"), ca = expand(opt("--ca")), tokenFile = expand(opt("--token-file"));
  if (!gw || !tokenFile) { console.error("usage: bridge.mjs --gw <wss://host:port> --token-file <file> [--ca ca.crt] [--port /dev/ttyACM0]"); process.exit(2); }
  holdLogger();  // throws (the bridge exits) when the logger cannot be stopped; resumed on exit
  const b = new Bridge({ gw, ca, tokenFile, port: opt("--port") ?? "/dev/ttyACM0" });
  b.on("bridge", (s) => console.log(`[bridge] ${s}`));
  b.on("line", (l) => { if (!l.startsWith("@@")) console.log(l); });
  process.stdin.setEncoding("utf8");
  let acc = "";
  process.stdin.on("data", (d) => {
    acc += d; let i;
    while ((i = acc.indexOf("\n")) >= 0) {
      const l = acc.slice(0, i).trim(); acc = acc.slice(i + 1);
      if (l === "!gw down") b.gwDown(); else if (l === "!gw up") b.gwUp(); else if (l === "!quit") { b.close().then(() => process.exit(0)); } else if (l) b.cmd(l);
    }
  });
}
