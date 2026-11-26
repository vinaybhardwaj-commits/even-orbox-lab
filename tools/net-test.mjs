#!/usr/bin/env node
// End-to-end test of the knob network layer against the bench gateway and the bench app (facial trauma case).
//   tools/logger_guard.sh node tools/net-test.mjs serial   (serial bridge -> wss gateway)
//   tools/logger_guard.sh node tools/net-test.mjs wifi     (the knob's own Wi-Fi; needs wifi_ssid_N set; `--firewall` runs the drop test)
// The knob takes its token from NVS (set with knob-config.mjs); this script never sees it and prints no frame bodies.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Bridge } from "./bridge.mjs";
import { sleep } from "./serial.mjs";
import { holdLogger } from "./logger.mjs";

const mode = process.argv[2] ?? "serial";
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, "..");
const GW = "wss://192.168.1.23:43150";
const CA = path.join(process.env.HOME, ".config/knob-gateway/certs/ca.crt");
const APP = "http://100.86.4.104:43147";
const CASE = "open-maxfac-hyled", DEVICE = "knob1";
const golden = JSON.parse(fs.readFileSync(path.join(ROOT, "ref/golden.json"), "utf8"));

let pass = 0, fail = 0;
const check = (ok, what, extra) => { if (ok) { pass++; console.log("  PASS", what); } else { fail++; console.log("  FAIL", what, extra === undefined ? "" : JSON.stringify(extra)); } };
const step = (s) => console.log(`\n== ${s}`);

holdLogger();
const dev = new Bridge({ gw: GW, ca: CA, tokenFile: path.join(process.env.HOME, ".config/knob-gateway/tokens/knob1"), relay: mode === "serial" });
const lines = [];
dev.on("line", (l) => { lines.push(l); if (process.env.VERBOSE) console.log("  | " + l.slice(0, 160)); });
dev.on("bridge", (s) => { if (process.env.VERBOSE) console.log("  [bridge] " + s); });
let mark = 0;
const waitFor = async (re, ms = 15000, from = mark) => {
  const end = Date.now() + ms;
  for (;;) { for (let i = from; i < lines.length; i++) if (re.test(lines[i])) { mark = i + 1; return lines[i]; } if (Date.now() > end) return null; await sleep(40); }
};
const send = async (c, gap = 220) => { dev.cmd(c); await sleep(gap); };
const getRecord = async () => (await (await fetch(`${APP}/api/anaes-record?caseId=${CASE}`)).json()).record;
const postApp = async (body) => { const r = await fetch(`${APP}/api/anaes-record`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(`app ${r.status}`); };
const byFrom = (rec, seq) => rec.entries.filter((e) => e.from === `knob:${DEVICE}:${seq}` && !e.voids);
const voided = (rec) => new Set(rec.entries.filter((e) => e.voids).map((e) => e.voids));
const status = async () => { const from = lines.length; await send("net", 500); const l = lines.slice(from).filter((x) => /^net: (mode|case)=/.test(x)).join(" "); const o = {}; for (const m of l.matchAll(/(\w+)=(\S+)/g)) o[m[1]] = m[2]; return o; };
const lastStoreSeq = (from) => { for (let i = lines.length - 1; i >= from; i--) { const m = /^STORE seq=(\d+)/.exec(lines[i]); if (m) return +m[1]; } return null; };

const toCmd = (w) => w === "turn+" ? "sim turn +1" : w === "turn-" ? "sim turn -1" : w === "press" ? "sim press" : w === "hold" ? "sim hold" : w === "touchHold" ? "gesture hold"
  : w.startsWith("tap:") ? `sim tap ${w.slice(4)}` : w.startsWith("swipe:") ? `gesture ${w.slice(6)}` : w.startsWith("button:") ? `sim button ${w.slice(7)}` : null;
async function play(inputs) { for (const w of inputs) { const c = toCmd(w); if (!c) throw new Error("input " + w); await send(c, 260); } }
const wantFields = (body) => ("entries" in body ? body.entries : [body.entry]);
const fieldsMatch = (rec, want) => Object.entries(want).every(([k, v]) => rec[k] === v);

try {
  step(`0. start (${mode}): clear the queue, join the gateway`);
  await send("net off"); await send("q clear", 400); await send("net status", 300);
  await send(`net ${mode}`, 500);
  const w = await waitFor(/^net: welcome, clock set/, 40000);
  check(!!w, "hello -> welcome, clock set");
  check(!!(await waitFor(/^net: \d+ case\(s\) listed/, 15000)), "cases listed");
  await sleep(2500);
  let st = await status();
  check(st.mode === mode && st.link === "1" && st.welcomed === "1" && st.clock === "synced", "net status: linked, welcomed, clock synced", st);
  check(Number(st.menus) >= 1, "menu fetched for the case", st);
  const timeLine = lines.slice(-6).find((x) => /^net: time now /.test(x));
  if (timeLine) { const dt = Math.abs(Date.parse(timeLine.slice(14)) - Date.now()); check(dt < 5000, "knob clock within 5 s of the host clock", dt); }
  const rec0 = await getRecord();
  const before = rec0.entries.length;
  console.log(`   record has ${before} entries before the run`);

  step("1. seed the blood loss total, then every golden entry on the real facial menu");
  let m0 = lines.length;
  await send(`q addraw ${CASE} {"entry":{"group":"loss","entry":"estimated_blood_loss","volume_ml":250}}`, 300);
  check(!!(await waitFor(/^ACK seq=\d+ ok/, 20000, m0)), "seed acked");
  await send("net menu", 300); await sleep(2500);
  const entrySeqs = golden.sequences.filter((s) => s.store && !s.undo);
  const order = [...entrySeqs.filter((s) => s.menu === "general"), ...entrySeqs.filter((s) => s.menu === "regional")];
  const played = [];
  let regionalReady = false;
  for (const s of order) {
    if (s.menu === "regional" && !regionalReady) {
      await postApp({ caseId: CASE, action: "setup", card: "technique", data: { techniques: ["spinal"] }, by: "Net test setup" });
      regionalReady = true; await send("net menu", 300); await sleep(3000);
    }
    await send("gesture right", 300);
    const from = lines.length;
    await play(s.inputs);
    const seq = await (async () => { for (let k = 0; k < 40; k++) { const q = lastStoreSeq(from); if (q) return q; await sleep(100); } return null; })();
    const acked = seq && (await waitFor(new RegExp(`^ACK seq=${seq} ok`), 20000, from));
    check(!!seq && !!acked, `golden "${s.name}": stored (seq ${seq}) and acked`);
    if (seq) played.push({ s, seq });
  }
  const rec1 = await getRecord();
  let bodies = 0;
  for (const { s, seq } of played) {
    const got = byFrom(rec1, seq), want = wantFields(s.store.body);
    const ok = got.length === want.length && want.every((wf, k) => got[k] && fieldsMatch(got[k], wf) && got[k].by === `Knob ${DEVICE}`);
    check(ok, `record: seq ${seq} equals the golden body (${s.name})`, ok ? undefined : { got, want });
    if (ok) bodies++;
  }
  console.log(`   ${bodies}/${played.length} golden bodies matched exactly in the record`);

  step("2. undo of a sent entry (golden undo sequence)");
  const us = golden.sequences.find((s) => s.undo);
  await send("gesture right", 300);
  const f2 = lines.length;
  await play(us.inputs);
  const useq = await (async () => { for (let k = 0; k < 40; k++) { const q = lastStoreSeq(f2); if (q) return q; await sleep(100); } return null; })();
  check(!!useq, "undo sequence stored an entry", useq);
  const un = await waitFor(new RegExp(`^UNDONE seq=${useq} ok`), 20000, f2);
  const localUndo = lines.slice(f2).some((l) => l.startsWith(`UNDO local seq=${useq}`));
  check(!!un || localUndo, "undo answered (sent: UNDONE ok, or unsent: removed locally)", { un, localUndo });
  await sleep(1500);
  const rec2 = await getRecord();
  const target = byFrom(rec2, useq)[0];
  if (localUndo) check(!target, "undone before sending: nothing in the record");
  else check(!!target && voided(rec2).has(target.id), "record: the entry is cancelled");

  if (mode === "serial") {
    step("3. undo of an unsent entry (gateway down): removed locally, never sent");
    dev.gwDown(); await sleep(1500);
    await send("gesture right", 300);
    const f3 = lines.length;
    await play(["tap:2", "button:save"]);
    const s3 = await (async () => { for (let k = 0; k < 40; k++) { const q = lastStoreSeq(f3); if (q) return q; await sleep(100); } return null; })();
    await send("sim hold", 400);
    check(!!(await waitFor(new RegExp(`^UNDO local seq=${s3}`), 4000, f3)), "unsent undo removed from the queue");
    dev.gwUp();
    check(!!(await waitFor(/^net: welcome, clock set/, 30000, f3)), "link back after gateway up");
    await sleep(2500);
    check(byFrom(await getRecord(), s3).length === 0, "record never saw the undone entry");
  }

  step("4. wrong case is refused: red line, entry dropped, logged locally");
  const f4 = lines.length;
  await send("q addcase no-such-case-zz", 300);
  const rf = await waitFor(/^ACK seq=\d+ REFUSED, dropped: (.*)/, 20000, f4);
  check(!!rf && /not known/i.test(rf), "gateway refused the unknown case with its plain line", rf);
  const f4b = lines.length; await send("netlog", 600);
  check(lines.slice(f4b).some((l) => /refused: /.test(l)), "refusal is in the local log");
  st = await status(); check(st.queue === "0", "refused entry left the queue", st);

  step("5. queue across a reboot, then replay in order");
  if (mode === "serial") { dev.gwDown(); await sleep(1500); }
  else console.log("   (wifi mode: the firewall test below covers the drop; this step uses the link as is)");
  const f5 = lines.length;
  if (mode === "serial") {
    const t0 = Date.now();
    for (let k = 0; k < 3; k++) await send(`q addcase ${CASE}`, 350);
    const seqs5 = lines.slice(f5).flatMap((l) => { const m = /^q add\w* seq=(\d+)/.exec(l); return m ? [+m[1]] : []; });
    check(seqs5.length === 3, "3 entries queued while the gateway is down", seqs5);
    await send("reset", 300);
    check(!!(await waitFor(/^BOOT knob-fw/, 15000, f5)), "device rebooted (queue is in flash)");
    check(!!(await waitFor(/^READY/, 15000, f5)), "device ready");
    await sleep(1200);
    st = await status(); check(st.queue === "3" && st.unknown === "0", "after reboot: 3 queued, none unknown (time was absolute)", st);
    dev.gwUp();
    check(!!(await waitFor(/^net: welcome, clock set/, 40000, f5)), "reconnected and welcomed after the reboot");
    const acks = [];
    for (let k = 0; k < 3; k++) { const l = await waitFor(/^ACK seq=(\d+) ok/, 30000, f5); if (l) acks.push(+/seq=(\d+)/.exec(l)[1]); }
    check(JSON.stringify(acks) === JSON.stringify(seqs5), "replayed in order, each acked", { acks, seqs5 });
    await sleep(1500);
    const rec5 = await getRecord();
    check(seqs5.every((s) => byFrom(rec5, s).length === 1), "each replayed entry is in the record exactly once");
    const idx = seqs5.map((s) => rec5.entries.findIndex((e) => e.from === `knob:${DEVICE}:${s}`));
    check(idx.every((v, k) => k === 0 || v > idx[k - 1]), "record order = send order", idx);
    const tOk = seqs5.every((s) => { const e = byFrom(rec5, s)[0]; return e && Math.abs(Date.parse(e.t) - t0) < 60000; });
    check(tOk, "entry times are the real creation times (not the replay time)");

    step("6. time rule: entries made before the first welcome");
    dev.gwDown(); await sleep(500);
    await send("reset", 300);
    check(!!(await waitFor(/^READY/, 20000, lines.length - 1)), "rebooted with the gateway down (unsynced)");
    await sleep(1500);
    const f6 = lines.length, tA = Date.now();
    await send(`q addcase ${CASE}`, 350); await send(`q addcase ${CASE}`, 350);
    const seqsA = lines.slice(f6).flatMap((l) => { const m = /^q add\w* seq=(\d+)/.exec(l); return m ? [+m[1]] : []; });
    await sleep(3000); dev.gwUp();
    check(!!(await waitFor(/^net: welcome, clock set/, 40000, f6)), "welcome after the entries were made");
    for (let k = 0; k < 2; k++) check(!!(await waitFor(/^ACK seq=(\d+) ok/, 30000, f6)), `anchor entry ${k + 1} sent and acked`);
    await sleep(1500);
    const rec6 = await getRecord();
    check(seqsA.every((s) => { const e = byFrom(rec6, s)[0]; return e && Math.abs(Date.parse(e.t) - tA) < 6000; }), "anchor: t = creation time within 6 s (uptime anchor)", seqsA.map((s) => byFrom(rec6, s)[0]?.t));

    step("7. time rule: power lost before any welcome -> time unknown, never sent");
    dev.gwDown(); await sleep(500);
    await send("reset", 300);
    await waitFor(/^READY/, 20000, lines.length - 1); await sleep(1500);
    const f7 = lines.length;
    await send(`q addcase ${CASE}`, 350); await send(`q addcase ${CASE}`, 350);
    const seqsB = lines.slice(f7).flatMap((l) => { const m = /^q add\w* seq=(\d+)/.exec(l); return m ? [+m[1]] : []; });
    await send("reset", 300);
    await waitFor(/^READY/, 20000, f7 + 2); await sleep(1500);
    st = await status(); check(st.unknown === "2" && st.queue === "2", "after power loss: 2 entries marked time unknown", st);
    const f7b = lines.length; await send("q list", 600);
    check(lines.slice(f7b).filter((l) => /UNKNOWN/.test(l)).length === 2, "q list shows them as UNKNOWN (never sent)");
    dev.gwUp();
    check(!!(await waitFor(/^net: welcome, clock set/, 40000, f7b)), "gateway welcome after that");
    await sleep(8000);
    const rec7 = await getRecord();
    check(seqsB.every((s) => byFrom(rec7, s).length === 0), "unknown-time entries never reached the record");
    st = await status(); check(st.queue === "2" && st.unknown === "2", "they stay queued and flagged", st);
    await send("q clear", 400);
  } else {
    // wifi mode: drop the network with a firewall rule (sudo, ours) for 60 s while entries queue, then replay.
    if (process.argv.includes("--firewall")) {
      const f5w = lines.length;
      execFileSync("sudo", ["-n", "iptables", "-I", "INPUT", "1", "-p", "tcp", "--dport", "43150", "-m", "comment", "--comment", "knob-test-drop", "-j", "DROP"]);
      execFileSync("sudo", ["-n", "iptables", "-I", "OUTPUT", "1", "-p", "tcp", "--sport", "43150", "-m", "comment", "--comment", "knob-test-drop", "-j", "DROP"]);
      try {
        console.log("   firewall rule in: port 43150 blocked for 60 s");
        await sleep(1000);
        const seqsW = [];
        for (let k = 0; k < 3; k++) { await send(`q addcase ${CASE}`, 350); }
        await sleep(55000);
      } finally {
        execFileSync("sudo", ["-n", "iptables", "-D", "INPUT", "-p", "tcp", "--dport", "43150", "-m", "comment", "--comment", "knob-test-drop", "-j", "DROP"]);
        execFileSync("sudo", ["-n", "iptables", "-D", "OUTPUT", "-p", "tcp", "--sport", "43150", "-m", "comment", "--comment", "knob-test-drop", "-j", "DROP"]);
        console.log("   firewall rule removed");
      }
      const acks = [];
      for (let k = 0; k < 3; k++) { const l = await waitFor(/^ACK seq=(\d+) ok/, 90000, f5w); if (l) acks.push(+/seq=(\d+)/.exec(l)[1]); }
      check(acks.length === 3 && acks.every((v, k) => k === 0 || v > acks[k - 1]), "after the drop the queue replayed in order", acks);
      const rec5 = await getRecord();
      check(acks.every((s) => byFrom(rec5, s).length === 1), "each replayed once in the record");
    }
  }

  step("8. case switch through the gateway (nav -> menu fetch by request id)");
  await send("gesture right", 300);
  const home = JSON.parse(fs.readFileSync(path.join(ROOT, "ref/menu_facial.json"), "utf8")).home;
  const ci = home.findIndex((n) => n.kind === "case");
  if (ci >= 0) {
    const f8 = lines.length;
    await send(`sim tap ${ci}`, 400);
    await send("view", 500);
    const cur = lines.slice(f8).join("\n");
    await send("sim tap 0", 400);
    const f8b = lines.length;
    await send("sim button switch", 500);
    const sw = await waitFor(/^SWITCH_CASE (\S+) req=(\d+)/, 8000, f8b);
    const back = await waitFor(/^net: switched to /, 15000, f8b);
    check(!!sw && !!back, "switch confirmed: SWITCH_CASE sent, menu adopted", { sw, back });
    if (sw) {
      const newCase = sw.split(" ")[1];
      await send("gesture right", 300);
      const f8c = lines.length;
      const stNow = await status();
      check(stNow.case === newCase, "device now on the new case", stNow);
      // go back to the facial case
      await send(`sim tap ${ci}`, 400);
      const rows = lines.slice(f8c).join("\n");
      await send("view", 500);
      const cl = lines.slice(f8c).filter((l) => /^\s+[> ]\s*\[\d+\]/.test(l)); // case rows
      const want = cl.findIndex((l) => /facial/i.test(l));
      if (want >= 0) { await send(`sim tap ${want}`, 400); await send("sim button switch", 500); check(!!(await waitFor(/^net: switched to /, 15000, f8c)), "switched back to the facial case"); }
      else console.log("   (could not find the facial row to switch back; setting the case through config is needed)");
    }
  } else console.log("   (menu has no case row)");
  console.log(`\nRECORD GETs done. Facial case entries now ${(await getRecord()).entries.length}`);
} catch (e) {
  fail++; console.log("ERROR", e?.stack ?? e);
} finally {
  await dev.close();
}
console.log(`\nRESULT passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
