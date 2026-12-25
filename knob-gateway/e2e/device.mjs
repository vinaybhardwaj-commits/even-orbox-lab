// End-to-end check: a headless knob device against the real gateway (wss, test CA) and the real app (record API).
// The device "e2e" is bound to the OT in OT (default OT3); the test app's active case for that OT is set here through the app's POST /api/anaes-record/active (test app only).
// Env: GW_URL, CA_FILE, TOKEN_FILE, APP_URL, CASE_ID, OT, RESTART (path of gw-restart.sh; needs GW_PIDFILE and KNOB_GATEWAY_CONFIG in the env).
// The app takes a knob entry only when the press was while the case was active, so every entry states a time of now (less its `off`).
// Run it on a fresh test store: step 1 wants an empty record, and step 10 signs it. About 45 s of it is waiting.
// It sends up to 80 messages a second, so the gateway of the test needs a high limit ("max_messages_per_second": 100 is the most a config may ask for).
// No patient data: case ids only. Exit code 0 when every check passes.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import WebSocket from "ws";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const env = (k, d) => process.env[k] ?? d;
const GW_URL = env("GW_URL", "wss://127.0.0.1:43146");
const CA = readFileSync(env("CA_FILE", "/tmp/knob-int-certs/ca.crt"));
const TOKEN = readFileSync(env("TOKEN_FILE", "/tmp/knob-int-token"), "utf8").trim();
const APP = env("APP_URL", "http://127.0.0.1:43145");
const CASE = env("CASE_ID", "open-maxfac-hyled");
const RESTART = env("RESTART", path.join(ROOT, "knob-gateway/e2e/gw-restart.sh"));
const DEVICE = "e2e";
const OT = env("OT", "OT3");
const FROM = (seq) => `knob:${DEVICE}:${seq}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const jitiPath = createRequire(path.join(ROOT, "package.json")).resolve("jiti");
const { createJiti } = await import(pathToFileURL(jitiPath).href);
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(ROOT, "src") }, interopDefault: true });
const N = await jiti.import(path.join(ROOT, "src/lib/knob/nav.ts"));
const golden = JSON.parse(readFileSync(path.join(ROOT, "src/lib/knob/golden.json"), "utf8"));

let passed = 0, failed = 0, recordGets = 0;
const check = (ok, what, extra) => { if (ok) passed++; else { failed++; console.log("FAIL", what, extra === undefined ? "" : JSON.stringify(extra)); } };
const step = (name) => console.log(`\n== ${name}`);

// ---- the app record (read side only; the device itself never writes there) ----
async function getRecord() {
  recordGets++;
  const res = await fetch(`${APP}/api/anaes-record?caseId=${CASE}`);
  const json = await res.json();
  return json.record;
}
const voided = (rec) => new Set(rec.entries.filter((e) => e.voids).map((e) => e.voids));
const standing = (rec) => { const v = voided(rec); return rec.entries.filter((e) => !e.voids && !v.has(e.id)); };
const byFrom = (rec, from) => rec.entries.filter((e) => e.from === from && !e.voids);
async function setActive(caseId) {
  const res = await fetch(`${APP}/api/anaes-record/active`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ot: OT, caseId }) });
  if (!res.ok) throw new Error(`active: ${res.status} ${await res.text()}`);
}
async function appWrite(body) {
  const res = await fetch(`${APP}/api/anaes-record`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: CASE, by: "E2E setup", ...body }) });
  if (!res.ok) throw new Error(`${body.action} ${body.card ?? body.part ?? ""}: ${res.status} ${await res.text()}`);
}
const appSetup = (card, data) => appWrite({ action: "setup", card, data });

// ---- the device ----
class Dev {
  constructor() { this.frames = []; this.closed = false; this.waiters = []; }
  async connect() {
    this.frames = []; this.closed = false;
    const ws = new WebSocket(GW_URL, { ca: CA });
    await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
    ws.on("message", (d) => { this.frames.push(JSON.parse(d.toString())); this.poke(); });
    ws.on("close", (code) => { this.closed = code; this.poke(); });
    ws.on("error", () => {});
    this.ws = ws;
    ws.send(JSON.stringify({ type: "hello", device: DEVICE, token: TOKEN, fw: "e2e" }));
    await this.next((f) => f.type === "welcome");
    // the gateway tells the knob its OT's active case at once: a menu, or no_case
    this.first = await this.next((f) => f.type === "menu" || f.type === "no_case");
  }
  poke() { this.waiters.splice(0).forEach((w) => w()); }
  async next(match, ms = 8000) {
    const end = Date.now() + ms;
    for (;;) {
      const i = this.frames.findIndex(match);
      if (i >= 0) return this.frames.splice(i, 1)[0];
      if (this.closed !== false) throw new Error(`socket closed (${this.closed})`);
      if (Date.now() > end) throw new Error("timeout waiting for a frame");
      await new Promise((r) => { this.waiters.push(r); setTimeout(r, 50); });
    }
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  /** A short gap before each request: without it this script is faster than any limit a gateway config allows. */
  async pace() { await sleep(12); }
  // `off` undefined: as the older knob software, which does not say when the press was.
  async entry(seq, caseId, t, body, off) { await this.pace(); this.send({ type: "entry", seq, caseId, t, body, ...(off === undefined ? {} : { off }) }); return this.next((f) => f.type === "ack" && f.seq === seq); }
  async undo(seq) { await this.pace(); this.send({ type: "undo", seq }); return this.next((f) => f.type === "undone" && f.seq === seq); }
  async menu(caseId = CASE) { await this.pace(); this.send({ type: "menu", caseId }); const f = await this.next((f) => f.type === "menu" || f.type === "no_case" || f.type === "error"); return f.type === "menu" ? f.menu : f; }
  close() { try { this.ws.close(); } catch {} }
}

// ---- time: the event `offsetMin` minutes before now, the moment of the press ----
const nextT = (offsetMin = 0) => new Date(Date.now() - offsetMin * 60000).toISOString();

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fieldsMatch = (rec, want) => Object.entries(want).every(([k, v]) => rec[k] === v);

const dev = new Dev();
const sent = new Map(); // seq -> { t, body, ids }
let seq = 0;

// Plays one golden sequence on the REAL menu, like the firmware: effects go to the gateway, acks and menu re-fetches go back in.
async function play(sc, label) {
  const menu = await dev.menu();
  let state = N.initial(menu, { tzMin: 330, seq });
  const now = Date.now();
  const effects = [];
  const apply = async (input) => {
    const r = N.step(state, input, now);
    state = r.state;
    if (!r.effect) return;
    effects.push(r.effect);
    if (r.effect.store) {
      const s = r.effect.store;
      seq = Math.max(seq, s.seq);
      const t = nextT(s.t_offset_min);
      const ack = await dev.entry(s.seq, s.caseId, t, s.body, s.t_offset_min);
      check(ack.ok === true && Array.isArray(ack.ids) && ack.ids.length >= 1, `${label}: ack ok`, ack);
      sent.set(s.seq, { t, body: s.body, caseId: s.caseId, ids: ack.ids });
      state = N.step(state, { type: "ack", seq: s.seq, ok: ack.ok, ids: ack.ids, error: ack.error }, now).state;
      state = N.step(state, { type: "menu", menu: await dev.menu() }, now).state; // firmware rule: re-fetch after a store
    } else if (r.effect.undo !== undefined) {
      const ack = await dev.undo(r.effect.undo);
      check(ack.ok === true, `${label}: undo ack ok`, ack);
      state = N.step(state, { type: "undo_ack", seq: r.effect.undo, ok: ack.ok, error: ack.error }, now).state;
      state = N.step(state, { type: "menu", menu: await dev.menu() }, now).state;
    }
  };
  for (const name of sc.inputs) {
    const input = name === "turn+" ? { type: "turn", dir: 1 } : name === "turn-" ? { type: "turn", dir: -1 } : { type: name };
    await apply(input);
  }
  return effects;
}

try {
  step("1. connect (wss, test CA) and read the real menu");
  await setActive(CASE);
  await dev.connect();
  check(dev.first.type === "menu" && dev.first.menu.caseId === CASE, "after welcome the gateway pushes the menu of the OT's active case", dev.first.type);
  check(dev.first.late === true, "the menu frame says late: true", dev.first.late);
  dev.send({ type: "menu", caseId: CASE });
  const timed = await dev.next((f) => f.type === "menu");
  check(Math.abs(Date.parse(timed.now) - Date.now()) < 2000 && dev.first.now === undefined, "an answer to `menu` carries the time, a push does not", timed.now);
  const menu0 = await dev.menu();
  check(menu0.caseId === CASE, "menu is for the case", menu0.caseId);
  check(menu0.v === 2 && Array.isArray(menu0.home) && menu0.home.length === 9 && menu0.home.every((n) => n.kind === "section" && n.icon), "real menu has the nine-section home ring", menu0.home?.length);
  const rec0 = await getRecord();
  check(rec0.entries.length === 0, "record starts empty", rec0.entries.length);

  step("2. seed the blood loss total (250 mL) so the 250 -> 350 sequence has its starting point");
  seq = 1;
  const seedT = nextT();
  const seedBody = { entry: { group: "loss", entry: "estimated_blood_loss", volume_ml: 250 } };
  const seedAck = await dev.entry(1, CASE, seedT, seedBody);
  check(seedAck.ok === true, "seed ack ok", seedAck);
  sent.set(1, { t: seedT, body: seedBody, caseId: CASE, ids: seedAck.ids });

  step("3. golden entries on the real menu (general tray), then the regional ones");
  const entrySeqs = golden.sequences.map((s, i) => ({ s, i })).filter(({ s }) => s.store && !s.undo);
  const order = [...entrySeqs.filter(({ s }) => s.menu === "general"), ...entrySeqs.filter(({ s }) => s.menu === "regional")];
  const goldenSeq = new Map();
  for (const { s, i } of order) {
    if (s.menu === "regional" && !goldenSeq.has("regional-ready")) {
      await appSetup("technique", { techniques: ["spinal"] }); // the regional tray comes from the technique card (app setup, not the knob)
      goldenSeq.set("regional-ready", true);
      const m = await dev.menu();
      check(m.home[0].children.some((n) => n.id === "drug:dexmedetomidine"), "regional menu offers dexmedetomidine after the technique card");
    }
    const before = seq;
    const effects = await play(s, `golden ${i} ${s.name}`);
    const stores = effects.filter((e) => e.store);
    check(stores.length === 1, `golden ${i}: one store effect`, effects.length);
    if (stores.length === 1) {
      check(same(stores[0].store.body, s.store.body), `golden ${i}: body equals golden`, { got: stores[0].store.body, want: s.store.body });
      check(stores[0].store.t_offset_min === s.store.t_offset_min, `golden ${i}: t_offset_min`);
      goldenSeq.set(i, stores[0].store.seq);
      check(stores[0].store.seq > before, `golden ${i}: seq advances`);
    }
  }
  const rec1 = await getRecord();
  let bodiesOk = 0;
  for (const [s, info] of sent) {
    const want = "entries" in info.body ? info.body.entries : [info.body.entry];
    const got = byFrom(rec1, FROM(s));
    check(got.length === want.length, `record has ${want.length} entry(ies) for ${FROM(s)}`, got.length);
    want.forEach((w, k) => {
      const g = got[k];
      if (!g) return;
      const ok = fieldsMatch(g, w) && g.by === "Knob e2e" && g.from === FROM(s) && Date.parse(g.t) === Date.parse(info.t);
      check(ok, `record entry ${FROM(s)}[${k}] exact body, by "Knob e2e", t as sent`, { g, w });
      if (ok) bodiesOk++;
    });
  }
  console.log(`   record GET #${recordGets}: ${rec1.entries.length} entries, ${standing(rec1).length} standing, ${bodiesOk} bodies matched exactly`);

  step("4. undo one entry (golden: store then hold on the Result)");
  const undoSc = golden.sequences.find((s) => s.undo);
  const ue = await play(undoSc, "undo golden");
  check(ue.some((e) => e.undo !== undefined), "undo effect produced");
  const undoneSeq = ue.find((e) => e.undo !== undefined)?.undo;
  const rec2 = await getRecord();
  const target = byFrom(rec2, FROM(undoneSeq))[0];
  check(!!target && voided(rec2).has(target.id), `entry ${FROM(undoneSeq)} is cancelled in the record`);
  const again = await dev.undo(undoneSeq);
  check(again.ok === true, "second undo of the same entry is ok (already cancelled)", again);
  console.log(`   record GET #${recordGets}: ${rec2.entries.length} entries, ${standing(rec2).length} standing`);

  step("5. resend 3 old seqs: dup, nothing written");
  const oldSeqs = [...sent.keys()].filter((s) => s !== undoneSeq).slice(0, 3);
  const countBefore = (await getRecord()).entries.length;
  for (const s of oldSeqs) {
    const info = sent.get(s);
    const ack = await dev.entry(s, info.caseId, info.t, info.body);
    check(ack.ok === true && ack.dup === true && same(ack.ids, info.ids), `seq ${s} resend is dup with the same ids`, ack);
  }
  const countAfter = (await getRecord()).entries.length;
  check(countAfter === countBefore, "nothing written by the 3 resends", { countBefore, countAfter });
  console.log(`   record GETs so far ${recordGets}: ${countBefore} -> ${countAfter} entries`);

  step("6. refusals: wrong case, forbidden actions");
  const base = (await getRecord()).entries.length;
  const t = nextT();
  const refuse = async (what, p) => { const ack = await p; check(ack.ok === false && typeof ack.error === "string", `${what} refused`, ack); };
  await refuse("unknown case", dev.entry(900, "no-such-case-zz", t, { entry: { group: "event", entry: "induction" } }));
  await refuse("old seq sent for another case", dev.entry(oldSeqs[0], "ot3-20261111-case1", sent.get(oldSeqs[0]).t, sent.get(oldSeqs[0]).body));
  await refuse("action sign in body", dev.entry(901, CASE, t, { entry: { group: "event", entry: "induction" }, action: "sign" }));
  await refuse("action closeout in body", dev.entry(902, CASE, t, { action: "closeout", entry: { group: "event", entry: "induction" } }));
  await refuse("setup in body", dev.entry(903, CASE, t, { setup: { card: "tray", data: {} } }));
  // Forged record fields (voids, from, by) are dropped by the gateway's allow-list: the entry is written with the gateway's own from and by and no voids.
  const forged = [[904, { voids: "x" }], [905, { from: "setup:antibiotic:0" }], [906, { by: "Dr X" }]];
  for (const [fs, extra] of forged) {
    const ack = await dev.entry(fs, CASE, t, { entry: { group: "event", entry: "induction", ...extra } });
    check(ack.ok === true, `forged ${Object.keys(extra)[0]} does not stop the entry`, ack);
    const w = byFrom(await getRecord(), FROM(fs))[0];
    check(!!w && w.by === "Knob e2e" && w.from === FROM(fs) && w.voids === undefined, `forged ${Object.keys(extra)[0]} had no effect`, w);
  }
  dev.send({ type: "sign", caseId: CASE }); const e1 = await dev.next((f) => f.type === "error");
  check(typeof e1.error === "string", "message type sign gets an error frame", e1);
  dev.send({ type: "void", caseId: CASE, ids: ["x"] }); const e2 = await dev.next((f) => f.type === "error");
  check(typeof e2.error === "string", "message type void gets an error frame", e2);
  const afterRefuse = (await getRecord()).entries.length;
  check(afterRefuse === base + 3, "refusals wrote nothing; the 3 allow-listed entries wrote 3", { base, afterRefuse });

  step("7. menu re-fetch after a store shows the new blood loss total");
  const lossLabel = (m) => JSON.stringify(m.home.find((n) => n.id === "bloodloss").children[0]);
  const lossBefore = lossLabel(await dev.menu());
  seq = Math.max(seq, 950);
  const lt = nextT();
  const lack = await dev.entry(951, CASE, lt, { entry: { group: "loss", entry: "estimated_blood_loss", volume_ml: 450 } });
  check(lack.ok === true, "blood loss 450 stored", lack);
  const lossAfter = lossLabel(await dev.menu());
  check(JSON.parse(lossBefore).body.entry.volume_ml === 350, "before: menu total is 350", lossBefore.slice(0, 200));
  check(JSON.parse(lossAfter).body.entry.volume_ml === 450, "after: menu total is 450", lossAfter.slice(0, 200));

  step("8. SIGKILL the gateway (by PID), queue 20 entries, restart, replay in order");
  const recPre = await getRecord();
  const preStanding = standing(recPre).length;
  execFileSync("sh", [RESTART, "kill"], { stdio: "inherit" });
  const code = await (async () => { for (let i = 0; i < 50 && dev.closed === false; i++) await sleep(100); return dev.closed; })();
  check(code !== false, "device sees the socket close after the kill", code);
  const queue = [];
  for (let k = 0; k < 20; k++) queue.push({ seq: 1001 + k, caseId: CASE, t: nextT(), body: { entry: { group: "drug", entry: "opioid", name: "fentanyl", dose: 25, unit: "mcg", mode: "bolus" } } });
  let down = false;
  try { await dev.connect(); } catch { down = true; }
  check(down, "gateway is down while the queue builds");
  execFileSync("sh", [RESTART, "start"], { stdio: "inherit" });
  let up = false;
  for (let i = 0; i < 50 && !up; i++) { try { await dev.connect(); up = true; } catch { await sleep(200); } }
  check(up, "device reconnects after the restart");
  const order2 = [];
  for (const q of queue) {
    const ack = await dev.entry(q.seq, q.caseId, q.t, q.body);
    check(ack.ok === true && ack.dup !== true, `queued seq ${q.seq} acked ok, not dup`, ack);
    order2.push(q.seq);
    await sleep(120);
  }
  const recPost = await getRecord();
  const written = queue.map((q) => byFrom(recPost, FROM(q.seq)));
  check(written.every((w) => w.length === 1), "each of the 20 queued seqs appears exactly once", written.map((w) => w.length));
  const idx = queue.map((q) => recPost.entries.findIndex((e) => e.from === FROM(q.seq)));
  check(idx.every((v, k) => k === 0 || v > idx[k - 1]), "the 20 are in the record in send order", idx);
  check(standing(recPost).length === preStanding + 20, "standing entries grew by exactly 20", { preStanding, now: standing(recPost).length });
  // replay the whole queue again: all dup, nothing more written
  for (const q of queue.slice(0, 5)) { const a = await dev.entry(q.seq, q.caseId, q.t, q.body); check(a.ok === true && a.dup === true, `second replay of ${q.seq} is dup`, a); await sleep(120); }
  check((await getRecord()).entries.length === recPost.entries.length, "second replay wrote nothing");
  console.log(`   record GETs so far ${recordGets}: ${recPost.entries.length} entries, ${standing(recPost).length} standing`);

  step("9. the OR Box changes the active case: no_case, a late entry, the 10 s void exception, and a press after the close");
  const noCaseFrame = async (ms = 15000) => dev.next((f) => f.type === "no_case", ms);
  const menuFrame = async (ms = 15000) => dev.next((f) => f.type === "menu", ms);
  const induction = { entry: { group: "event", entry: "induction" } };
  const PAST_SLACK_MS = 16000; // the app allows 15 s around the time the case was active
  const closedRefusal = (ack) => ack.ok === false && ack.error === "case_closed" && ack.retry === undefined;
  const w1 = await dev.entry(1100, CASE, nextT(), induction, 0);
  check(w1.ok === true, "an entry is stored while the case is active", w1);
  const held = nextT(2); // pressed now for an event 2 minutes ago, and sent only after the close
  await setActive(null);
  check((await noCaseFrame()).type === "no_case", "no_case is pushed when the OT's active case is cleared");
  const sentLate = await dev.entry(1101, CASE, held, induction, 2);
  check(sentLate.ok === true && sentLate.dup !== true, "an entry made before the close and sent after it is stored", sentLate);
  check(byFrom(await getRecord(), FROM(1101)).length === 1, "the late entry is in its own case, once");
  const lateDup = await dev.entry(1101, CASE, held, induction);
  check(lateDup.ok === true && lateDup.dup === true && same(lateDup.ids, sentLate.ids), "its resend without `off` is a duplicate", lateDup);
  const lastVoid = await dev.undo(1101);
  check(lastVoid.ok === true, "the void of the device's own last entry within 10 s of its store is allowed", lastVoid);
  // an older entry cannot be undone once the case is closed
  const oldUndo = await dev.undo(1001);
  check(oldUndo.ok === false && oldUndo.error === "case_closed", "an older entry of the closed case cannot be undone", oldUndo);
  await sleep(PAST_SLACK_MS);
  const afterT = nextT();
  const after = await dev.entry(1103, CASE, afterT, induction, 0);
  check(closedRefusal(after), "an entry made after the close is refused case_closed, with no retry", after);
  await sleep(PAST_SLACK_MS); // the case opens again well after that press
  await setActive(CASE);
  check((await menuFrame()).menu.caseId === CASE, "the menu is pushed when the active case is set again");
  const afterAgain = await dev.entry(1103, CASE, afterT, induction, 0);
  check(closedRefusal(afterAgain), "it is refused also after the case is active again", afterAgain);
  check(byFrom(await getRecord(), FROM(1103)).length === 0, "the refused entry was not written");
  const t2 = nextT();
  const w2 = await dev.entry(1102, CASE, t2, induction, 0);
  check(w2.ok === true, "an entry is stored again", w2);
  await setActive(null);
  await noCaseFrame();
  await sleep(10500);
  const late = await dev.undo(1102);
  check(late.ok === false && late.error === "case_closed", "the void exception ends after 10 s", late);
  await setActive(CASE);
  await menuFrame();

  step("10. sign the record: no entry is taken");
  await appSetup("technique", { techniques: ["spinal"] });
  await appSetup("airway", {});
  const ago = (min) => ({ t: nextT(min), source: "E2E" });
  await appWrite({ action: "closeout", part: "times", data: { anaes_start: ago(40), surgery_start: ago(30), surgery_end: ago(20), anaes_end: ago(10) } });
  await appWrite({ action: "closeout", part: "totals", data: Object.fromEntries(["crystalloid", "red_cells", "plasma", "platelets", "urine", "loss"].map((k) => [k, { measured: false, source: "E2E" }])) });
  await appWrite({ action: "closeout", part: "transfer", data: { to: "Recovery", t: nextT() } });
  await appWrite({ action: "sign", name: "E2E signer" });
  const signedCount = (await getRecord()).entries.length;
  const s1 = await dev.entry(1200, CASE, nextT(), induction, 0);
  check(s1.ok === false && s1.error === "record_signed" && s1.retry === undefined, "a signed record answers record_signed", s1);
  const s2 = await dev.entry(1201, CASE, nextT(), induction);
  check(s2.ok === false && s2.error === "The record is signed, so nothing was stored." && s2.retry === undefined, "older knob software gets the sentence", s2);
  const s3 = await dev.entry(1102, CASE, t2, induction, 0);
  check(s3.ok === true && s3.dup === true, "a resend of a stored entry is still a duplicate", s3);
  check((await getRecord()).entries.length === signedCount, "the signed record took nothing");

  const final = await getRecord();
  console.log(`\nFINAL record: ${final.entries.length} entries, ${standing(final).length} standing, ${voided(final).size} cancelled; record GETs ${recordGets}`);
} catch (e) {
  failed++; console.log("ERROR", e?.stack ?? e);
} finally {
  dev.close();
}
console.log(`\nRESULT passed=${passed} failed=${failed}`);
process.exit(failed === 0 ? 0 : 1);
