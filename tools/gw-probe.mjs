// Probe: hello -> welcome -> cases through a relay, token read from the file, never printed. Usage: node tools/gw-probe.mjs wss://host:port [tokenfile]
import fs from "node:fs"; import WebSocket from "ws";
const url = process.argv[2], tf = (process.argv[3] || "~/.config/knob-gateway/tokens/knob1").replace(/^~/, process.env.HOME);
const ca = fs.readFileSync(new URL("../certs/knob-ca.crt", import.meta.url));
const ws = new WebSocket(url, { ca });
const t = setTimeout(() => { console.log("probe: timeout"); process.exit(1); }, 10000);
ws.on("error", (e) => { console.log("probe: error", e.code || e.message); process.exit(1); });
ws.on("open", () => ws.send(JSON.stringify({ type: "hello", device: "knob1", token: fs.readFileSync(tf, "utf8").trim(), fw: "probe" })));
ws.on("message", (d) => { const f = JSON.parse(d); console.log("probe: got", f.type, f.type === "cases" ? f.cases.length + " cases" : f.type === "welcome" ? f.now : ""); if (f.type === "welcome") ws.send(JSON.stringify({ type: "cases" })); else if (f.type === "cases") { clearTimeout(t); ws.close(); } });
ws.on("close", (c) => { console.log("probe: closed", c); process.exit(0); });
