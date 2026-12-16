#!/usr/bin/env node
// Writes the knob's configuration over USB serial. Values come from STDIN only, as KEY=VALUE lines; nothing is echoed or logged.
// Keys: wifi_ssid_1..4, wifi_psk_1..4, gw_url_1..2 (wss://...), gw_mode_1..2 (own|public), gw_net_1..2 (SSID the entry applies to),
//       device, token, case. Prints only "<key> set" (or "<key> FAILED: <the knob's plain line>").
// Flags: --token-file <path>  read the token straight from that file (never through stdout or stdin)
//        --ca-file <path>     send our own CA certificate (public) from a PEM file
//        --unset <key>        remove a key (repeatable)
// Example: printf 'wifi_ssid_1=Home\nwifi_psk_1=...\n' | node tools/knob-config.mjs --token-file ~/.config/knob-gateway/tokens/knob1
// The logger (bvt_logger.py) is stopped around the write and always resumed (tools/logger_guard.sh checks its command line).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Port, sleep } from "./serial.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opts = (k) => args.flatMap((a, i) => (a === k ? [args[i + 1]] : []));
const expand = (p) => p.replace(/^~(?=\/)/, process.env.HOME);

{
  const { holdLogger } = await import("./logger.mjs");
  holdLogger();  // refuses to run when the logger cannot be stopped; resumed on exit
  const KEY = /^(wifi_ssid_[1-4]|wifi_psk_[1-4]|gw_url_[12]|gw_mode_[12]|gw_net_[12]|device|token|case)$/;
  const stdin = fs.readFileSync(0, "utf8").split("\n");
  const todo = [];
  for (const raw of stdin) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const i = line.indexOf("=");
    const key = i < 0 ? "" : line.slice(0, i).trim();
    if (!KEY.test(key)) { console.log("a line was skipped: not KEY=VALUE with a known key"); continue; }
    todo.push({ key, value: line.slice(i + 1) });
  }
  const tf = opts("--token-file")[0];
  if (tf) todo.push({ key: "token", value: fs.readFileSync(expand(tf), "utf8").trim() });
  const caf = opts("--ca-file")[0];
  const unset = opts("--unset");

  const port = new Port();
  const lines = [];
  port.on("line", (l) => lines.push(l));
  const waitFor = async (re, ms) => { const end = Date.now() + ms; for (;;) { const i = lines.findIndex((l) => re.test(l)); if (i >= 0) return lines.splice(i, 1)[0]; if (Date.now() > end) return null; await sleep(40); } };
  // The port may not reset on open: probe until the knob answers.
  let alive = false;
  for (let k = 0; k < 20 && !alive; k++) { port.write(""); port.write("cfg"); alive = !!(await waitFor(/^cfg name:/, 1500)); }
  if (!alive) { console.log("the knob did not answer"); port.close(); process.exit(1); }
  await sleep(200);
  lines.length = 0;
  let bad = 0;
  for (const { key, value } of todo) {
    port.write(`set ${key} ${value}`);
    const r = await waitFor(new RegExp(`^${key} set$|^set [a-z_]+:`), 5000);
    if (r === `${key} set`) console.log(`${key} set`);
    else { bad++; console.log(`${key} FAILED${r ? ": " + r.replace(/^set [a-z_]+: /, "") : " (no answer)"}`); }
  }
  for (const key of unset) { port.write(`unset ${key}`); const r = await waitFor(/ unset$/, 4000); console.log(r ? `${key} unset` : `${key} FAILED (no answer)`); }
  if (caf) {
    port.write("set ca");
    await waitFor(/^ca: send PEM/, 4000);
    for (const l of fs.readFileSync(expand(caf), "utf8").split("\n")) if (l.trim()) { port.write(l.trim()); await sleep(15); }
    port.write(".");
    const r = await waitFor(/^ca set/, 4000);
    if (r) console.log("ca set"); else { bad++; console.log("ca FAILED (no answer)"); }
  }
  port.close();
  process.exit(bad ? 1 : 0);
}
