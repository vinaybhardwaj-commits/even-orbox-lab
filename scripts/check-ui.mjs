#!/usr/bin/env node
// Browser + HTTP checks against a production build (npm run build first).
// Starts its own `next start` on PORT (default 43391) with a temporary private-cases dir.
// Needs the Playwright install from ~/.cache/eta-browser-check (see scripts/ui-text.mjs).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { makeWavePack } from "./fixtures/make-wave-pack.mjs";
import { launch, lapRoleText, codecChrome, launchCodec } from "./ui-text.mjs";

const root = process.cwd();
const port = Number(process.env.PORT ?? 43391);
const host = process.env.HOST ?? "localhost";
const url = `http://${host}:${port}`;
const work = mkdtempSync(join(tmpdir(), "orbox-ui-"));
const priv = join(work, "private");
const store = join(work, "store");
const outside = join(work, "outside");
for (const dir of [priv, store, outside]) mkdirSync(dir, { recursive: true });

// A tiny valid mp4 for the media route and for the film pane.
const tiny = join(work, "tiny.mp4");
await new Promise((resolve, reject) => spawn("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=160x90:d=3", "-pix_fmt", "yuv420p", tiny]).on("exit", (c) => (c === 0 ? resolve() : reject(new Error("ffmpeg")))));
const template = join(root, "public/cases/track-a");
const pack = (dir, mediaFile) => {
  cpSync(template, dir, { recursive: true });
  if (mediaFile) { mkdirSync(join(dir, "media/field"), { recursive: true }); copyFileSync(tiny, join(dir, "media/field", mediaFile)); }
};
pack(join(store, "linked"), "ok.mp4");               // symlinked pack dir (like TKR): must keep working
symlinkSync(join(store, "linked"), join(priv, "linked"));
pack(join(priv, "plain"), "ok.mp4");                 // ordinary private pack
pack(join(priv, "sim-lap-chole"), "shadow.mp4");     // private folder shadowed by the public lap pack
pack(join(priv, "evil-dir"));                        // media/ is a symlink out of the pack
copyFileSync(tiny, join(outside, "secret.mp4"));
symlinkSync(outside, join(priv, "evil-dir/media"));
pack(join(priv, "evil-file"));                       // a file inside media/ is a symlink out of the pack
mkdirSync(join(priv, "evil-file/media/field"), { recursive: true });
symlinkSync(join(outside, "secret.mp4"), join(priv, "evil-file/media/field/leak.mp4"));

makeWavePack(join(priv, "wave-fixture")); // FIXTURE synthetic contract-1.5 waves (7 ECG leads, pleth, abp, co2, resp)
// A wave pack whose channel folder and whole waves folder are symlinks out of the pack.
cpSync(join(priv, "wave-fixture"), join(priv, "wave-evil"), { recursive: true });
cpSync(join(priv, "wave-fixture"), join(priv, "wave-evil2"), { recursive: true });
copyFileSync(join(priv, "wave-fixture/tracks/waves/ecg_ii/00000.bin"), join(outside, "leak.bin"));
rmSync(join(priv, "wave-evil/tracks/waves/pleth/00000.bin"));
symlinkSync(join(outside, "leak.bin"), join(priv, "wave-evil/tracks/waves/pleth/00000.bin"));
cpSync(join(priv, "wave-fixture/tracks/waves"), join(outside, "waves"), { recursive: true });
rmSync(join(priv, "wave-evil2/tracks/waves"), { recursive: true });
symlinkSync(join(outside, "waves"), join(priv, "wave-evil2/tracks/waves"));
symlinkSync(join(root, "scripts/fixtures/role-pack"), join(priv, "role-fixture")); // theatre roles, tagged lines, tricky device log

// Real packs: every folder in ORBOX_PACK_DIRS (colon-separated; default ORBOX_PRIVATE_CASES_DIR, else ~/eta-data/orbox-private-cases)
// is linked into the private folder, never copied. A name seen twice is linked once; the later one as <name>.2.
// The packs the older checks need are found by what they hold: tkr = a timeline-only pack with the TKR note sheet,
// open = an open-field film pack with the facial-repair sheet. No id is named here.
const packDirs = (process.env.ORBOX_PACK_DIRS ?? process.env.ORBOX_PRIVATE_CASES_DIR ?? join(homedir(), "eta-data/orbox-private-cases")).split(":").filter(Boolean);
const realPacks = [];
for (const dir of packDirs) {
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
    const manifestPath = join(dir, name, "manifest.json");
    if (!existsSync(manifestPath)) continue;
    let as = name;
    for (let n = 2; existsSync(join(priv, as)) || lstatSync(join(priv, as), { throwIfNoEntry: false }); n += 1) as = `${name}.${n}`;
    symlinkSync(join(dir, name), join(priv, as));
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    realPacks.push({ id: as, kind: manifest.video?.kind ?? "none", sheet: manifest.note_agent?.sheet, t0: Date.parse(manifest.clock?.t0 ?? ""), manifest });
  }
}
const TKR = realPacks.find((item) => item.kind === "none" && item.sheet === "even-tkr-v0")?.id;
const haveTkr = Boolean(TKR);
const OPEN = realPacks.find((item) => item.kind === "open" && item.sheet === "even-open-facial-repair-v0")?.id;
const haveOpen = Boolean(OPEN);

// Note-agent fixtures: a seeded pack (sheet + synthetic seed with one conflict), a seed with no sheet, a sheet with a broken seed.
const seedFixture = readFileSync(join(root, "scripts/fixtures/note-seed-conflict.json"), "utf8");
const notePack = (id, { sheet, seed }) => {
  const dir = join(priv, id);
  pack(dir);
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.case_id = id;
  if (sheet) manifest.note_agent = { case: id, sheet };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  if (seed !== null) writeFileSync(join(dir, "derived/note_seed.json"), seed);
  if (id.startsWith("seeded-note")) {
    // The Heard items of the fixture cite these lines; a Heard item whose cite is not in the case is ignored.
    mkdirSync(join(dir, "tracks"), { recursive: true });
    const lines = [["fx-1", 120000, "Spinal anaesthesia was given before positioning."], ["fx-2", 180000, "Cefuroxime and tranexamic acid before incision."], ["fx-3", 1500000, "Blood loss about 500 ml."], ["fx-4", 1560000, "Compression dressing applied."]];
    writeFileSync(join(dir, "tracks/transcript.jsonl"), `${lines.map(([lineId, t, text]) => JSON.stringify({ id: lineId, t_rel_ms: t, t_end_ms: t + 4000, role: "surgeon", text })).join("\n")}\n`);
    manifest.sources = [...new Set([...(manifest.sources ?? []), "transcript"])];
    writeFileSync(manifestPath, JSON.stringify(manifest));
  }
};
const plainSeed0 = JSON.stringify({ sheet: "even-tkr-v0", items: [{ slot: "drain", text: "No drain.", source: "none", t_rel_ms: null }] });
for (const id of ["seeded-note", "seeded-note-b", "seeded-note-c", "seeded-note-d", "seeded-note-e"]) notePack(id, { sheet: "even-tkr-v0", seed: seedFixture }); // a note is kept once per case: a check that changes one has its own
notePack("seeded-many", { sheet: "even-tkr-v0", seed: plainSeed0 });
const plainSeed = JSON.stringify({ sheet: "even-tkr-v0", items: [{ slot: "drain", text: "No drain.", source: "none", t_rel_ms: null }] });
notePack("seeded-plain", { sheet: "even-tkr-v0", seed: plainSeed });
notePack("seeded-plain-b", { sheet: "even-tkr-v0", seed: plainSeed });
notePack("seeded-plain-c", { sheet: "even-tkr-v0", seed: plainSeed });
notePack("seed-no-sheet", { sheet: null, seed: seedFixture });
// noteprop: generic-sheet packs with clinical lines that fit a section (specimens, counts), one that fits none, and a non-clinical line.
// A note is kept once per case on the server, so every check that changes a note has a pack of its own.
const NP_LINES = [
  ["np-1", 300000, "clinical", "The gallbladder was inflamed and adherent to the omentum."],
  ["np-2", 600000, "clinical", "Specimen sent for histopathology in formalin."],
  ["np-3", 900000, "clinical", "Pressure is holding at one ten over seventy."],
  ["np-4", 1000000, "coordination", "Pass me the long scissors please."],
  ["np-5", 1200000, "clinical", "Swab and needle counts are correct."],
];
const GENERIC = "generic-operative-note-v0";
const npSeed = (sheet, extra = []) => JSON.stringify({ sheet, items: [
  { slot: "findings", text: "The gallbladder was inflamed and adherent to the omentum.", source: "heard", t_rel_ms: 300000, cite: "np-1" },
  { slot: "postop_plan", text: "Continue antibiotics and review in the morning.", source: "none", t_rel_ms: null },
  ...extra,
] });
const npFixture = (id, { sheet = GENERIC, seed = npSeed(sheet), procedure = "Laparoscopic cholecystectomy", team } = {}) => {
  notePack(id, { sheet, seed });
  const dir = join(priv, id);
  mkdirSync(join(dir, "tracks"), { recursive: true });
  writeFileSync(join(dir, "tracks/transcript.jsonl"), `${NP_LINES.map(([lineId, t, kind, text]) => JSON.stringify({ id: lineId, t_rel_ms: t, t_end_ms: t + 4000, role: "surgeon", text, text_en: text, lang: "en", kind, clinical_topic: "other" })).join("\n")}\n`);
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.sources = [...new Set([...(manifest.sources ?? []), "transcript"])];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const metaPath = join(dir, "meta.json");
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  if (procedure) meta.procedure = procedure;
  if (team) meta.team = team;
  writeFileSync(metaPath, JSON.stringify(meta));
};
const NPC = Object.fromEntries(["ins", "place", "ask", "ask2", "sign", "view", "act", "nabh", "type", "keyed", "reload", "stale", "uistale", "tab", "stop", "voice"].map((name) => [name, `np-${name}`]));
for (const id of Object.values(NPC)) npFixture(id);
// the held-by-the-record fixture: team, anaesthesia, pre-op diagnosis and findings are in the seed, the procedure and the team are in meta
npFixture("np-held", { seed: npSeed(GENERIC, [
  { slot: "anaesthesia", text: "General anaesthesia with an endotracheal tube.", source: "none", t_rel_ms: null },
  { slot: "pre_op_diagnosis", text: "Symptomatic gallstones.", source: "none", t_rel_ms: null },
]), team: [{ role: "Surgeon", name: "Test Surgeon" }, { role: "Anaesthetist", name: "Test Anaesthetist" }] });
// the knee sheet (long section names) with a clinical line that fits no section: the Not placed list at 390
npFixture("np-knee", { sheet: "even-tkr-v0", seed: JSON.stringify({ sheet: "even-tkr-v0", items: [{ slot: "drain", text: "No drain.", source: "none", t_rel_ms: null }] }), procedure: "Total knee replacement" });
// noteprop-3: one fixture per check (a recorded case has one note for everybody)
for (const id of ["np-n20", "np-n20b", "np-n20c", "np-n20d", "np-n21", "np-n21b", "np-n25", "np-n11", "np-r9", "np-n32", "np-n12", "np-n13", "np-n15", "np-n17", "np-n17ui", "np-n14", "np-n14b", "np-alias-a", "np-alias-b"]) npFixture(id);
// noteprop-4: the record holds the earlier questions' answers, so the drain question (then blood loss) is the first one asked
const heldUntil = (slots) => npSeed(GENERIC, slots.map((slot) => ({ slot, text: `Held ${slot}.`, source: "none", t_rel_ms: null })));
const BEFORE_DRAINS = ["surgeon_assistants", "anaesthesia", "pre_op_diagnosis", "procedure_performed", "findings", "implants", "specimens"];
npFixture("np-n20b", { seed: heldUntil(BEFORE_DRAINS) });
npFixture("np-n20c", { seed: heldUntil([...BEFORE_DRAINS, "drains"]) });
// a recorded case with no seed whose speech holds a blood loss, and one whose speech holds none
for (const [id, label] of [["np-n24", "The anaesthetist reported blood loss of 1.2 liters."], ["np-n24b", "The anaesthetist asked for the head to be raised a little."]]) {
  notePack(id, { sheet: GENERIC, seed: null });
  const dir = join(priv, id);
  mkdirSync(join(dir, "tracks"), { recursive: true });
  const t = 600000;
  writeFileSync(join(dir, "tracks/transcript.jsonl"), `${JSON.stringify({ id: `${id}-1`, t_rel_ms: t, t_end_ms: t + 4000, role: "anaesthetist", text: label, text_en: label, lang: "en" })}\n`);
  const eventsPath = join(dir, "derived/events.json");
  const events = JSON.parse(readFileSync(eventsPath, "utf8"));
  events.push({ id: "sv-900", t_start: t, t_end: t + 4000, kind: "haemostasis/blood loss", label, note: "", side: "none", lines: [`${id}-1`] });
  writeFileSync(eventsPath, JSON.stringify(events));
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.sources = [...new Set([...(manifest.sources ?? []), "transcript"])];
  manifest.flag = "real";
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const metaPath = join(dir, "meta.json");
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  meta.ebl = "Not in this pack";
  meta.procedure = "Craniotomy";
  writeFileSync(metaPath, JSON.stringify(meta));
}
// two packs that declare the same note case: they are two cases and keep two notes
for (const id of ["np-alias-a", "np-alias-b"]) {
  const manifestPath = join(priv, id, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.note_agent = { case: "np-alias-shared", sheet: GENERIC };
  writeFileSync(manifestPath, JSON.stringify(manifest));
}
// a simulated public case (like the lap chole demo): each visitor session has a note of its own
notePack("np-sim", { sheet: "even-lap-chole-v0", seed: null });
{
  const manifestPath = join(priv, "np-sim/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.flag = "simulated";
  writeFileSync(manifestPath, JSON.stringify(manifest));
}
// pack prose that names an alarm with its device code
pack(join(priv, "np-code-prose"));
{
  const events = JSON.parse(readFileSync(join(priv, "np-code-prose/derived/events.json"), "utf8"));
  writeFileSync(join(priv, "np-code-prose/derived/role.json"), JSON.stringify({ what_changed: [{ event_id: events[0].id, text: "NIBP high (150038) alarm, medium priority, lasted 12 s." }] }));
}
notePack("seed-broken", { sheet: "even-tkr-v0", seed: '{"sheet": "even-tkr-v0", "items": [' });
// milestones.json in the interim (wrong) shape: the case must load with no milestones and no error.
pack(join(priv, "interim-milestones"));
writeFileSync(join(priv, "interim-milestones/derived/milestones.json"), readFileSync(join(root, "scripts/fixtures/milestones-interim.json")));

if (await fetch(url).then(() => true, () => false)) throw new Error(`port ${port} is already in use; set PORT`);
const server = spawn("npx", ["next", "start", "-p", String(port), "-H", host], { cwd: root, env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv }, stdio: "ignore", detached: true });
// A second server with a key present, its speech upstream pointed at a stand-in (ports PORT+1 and PORT+2). The key is not a real one.
const stubPort = port + 1;
const keyedPort = port + 2;
const stubCalls = [];
const stub = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => { stubCalls.push(body); res.writeHead(200, { "content-type": "audio/mpeg" }); res.end(Buffer.from("ID3stub")); });
});
await new Promise((resolve) => stub.listen(stubPort, "127.0.0.1", resolve));
const keyedUrl = `http://127.0.0.1:${keyedPort}`;
const keyed = spawn("npx", ["next", "start", "-p", String(keyedPort), "-H", "127.0.0.1"], { cwd: root, env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ELEVENLABS_API_KEY: "stand-in-not-a-key", ELEVENLABS_BASE_URL: `http://127.0.0.1:${stubPort}` }, stdio: "ignore", detached: true });
let failures = 0;
let passes = 0;
let skips = 0;
let blockedSkips = 0;
/** A check that did not run. It is a failure when the pack declares note_agent (the seeded checks must run there). */
const skip = (name, reason, blocking = false) => { skips += 1; if (blocking) blockedSkips += 1; console.log(`SKIP ${name}: ${reason}`); };
const check = async (name, fn) => {
  if (process.env.UI_ONLY && !new RegExp(process.env.UI_ONLY).test(name)) return;
  try { await fn(); passes += 1; console.log(`PASS ${name}`); } catch (error) { failures += 1; console.log(`FAIL ${name}: ${error.message.split("\n")[0]}`); if (process.env.UI_DEBUG) console.log(error.message.split("\n").slice(1, 8).join("\n")); }
};
const finish = async (browser) => {
  await browser?.close().catch(() => undefined);
  try { process.kill(-server.pid); } catch {}
  try { process.kill(-keyed.pid); } catch {}
  stub.close();
  rmSync(work, { recursive: true, force: true });
  console.log(`\nPASS ${passes} / FAIL ${failures} / SKIP ${skips}`);
  console.log(failures ? `${failures} check(s) FAILED` : blockedSkips ? `${blockedSkips} seeded check(s) skipped while the pack declares note_agent` : "all UI checks passed");
  process.exit(failures || blockedSkips ? 1 : 0);
};
for (let i = 0; i < 60; i += 1) {
  try { if ((await fetch(url)).ok && (await fetch(keyedUrl)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 500));
}

// ---- F6 / F7 media route
const get = (path, headers) => fetch(`${url}/api/cases/${path}`, { headers }).then(async (r) => ({ status: r.status, size: (await r.arrayBuffer()).byteLength }));
await check("F6 media route: pack dir may be a symlink; plain private pack serves", async () => {
  for (const [path, headers, status] of [["linked/media/field/ok.mp4", undefined, 200], ["plain/media/field/ok.mp4", undefined, 200], ["plain/media/field/ok.mp4", { Range: "bytes=0-9" }, 206]]) {
    const got = (await get(path, headers)).status; assert.ok(got === status, `${path} ${JSON.stringify(headers)} got ${got} want ${status}`);
  }
});
await check("F6 media route: media/ symlinked out of the pack is refused", async () => {
  assert.equal((await get("evil-dir/media/secret.mp4")).status, 404);
});
await check("F6 media route: file symlink out of media/ and traversal are refused", async () => {
  assert.equal((await get("evil-file/media/field/leak.mp4")).status, 404);
  for (const bad of ["plain/media/..%2f..%2fplain/media/field/ok.mp4", "plain/media/field/..%2fok.mp4", "plain/media/%2e%2e/manifest.json"]) assert.equal((await get(bad)).status, 404, bad);
});
await check("F7 media route: ids shadowed by a public pack are not served", async () => {
  assert.equal((await get("sim-lap-chole/media/field/shadow.mp4")).status, 404);
  assert.equal((await get("track-a/media/field/ok.mp4")).status, 404);
});

// ---- browser
const browser = await launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const consoleErrors = [];
// (a minute with no file is a 404 by contract; the browser logs it, so a refused wave chunk is not a page error)
page.on("console", (m) => { if (m.type() === "error" && !(/status of 404/.test(m.text()) && /\/waves\//.test(m.location().url ?? ""))) consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(String(e)));
// The risk checks come first: later checks write notes for these packs.

// ---- demo-scores: risk block (RU1..)
const riskRows = [];
const riskPacks = realPacks.filter((item) => existsSync(join(priv, item.id, "tracks/physio.csv")));
const readRisk = async () => page.evaluate(() => {
  const block = document.querySelector("[data-risk-block]");
  if (!block) return null;
  const text = (sel) => block.querySelector(sel)?.innerText?.replace(/\s+/g, " ").trim() ?? null;
  const part = (key) => block.querySelector(`[data-risk-part=${key}]`);
  return { sas: text("[data-risk=sas]"), sasa: text("[data-risk=sasa]"), msas: text("[data-risk=msas]"), band: text("[data-risk=band]"), ebl: part("ebl")?.innerText?.replace(/\s+/g, " ").trim() ?? null, map: part("map")?.innerText?.replace(/\s+/g, " ").trim() ?? null, hr: part("hr")?.innerText?.replace(/\s+/g, " ").trim() ?? null, mark: part("ebl")?.querySelector("[data-source-mark]")?.getAttribute("data-source-mark") ?? null, all: block.innerText };
});
await check("RU1 the risk block renders on PACU and Night for every pack with rows; no status words; fill value carries no mark", async () => {
  assert.ok(riskPacks.length >= 1);
  for (const item of riskPacks) {
    const meta = JSON.parse(readFileSync(join(priv, item.id, "meta.json"), "utf8"));
    await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
    if (item.id !== (await page.locator("#case-select option").first().getAttribute("value"))) await page.selectOption("#case-select", item.id);
    await page.waitForTimeout(700);
    for (const role of ["PACU", "Night"]) {
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForSelector("[data-risk-block]", { timeout: 8000 });
      await page.waitForTimeout(600);
      const r = await readRisk();
      assert.ok(r && /risk after surgery/i.test(r.all), `${item.id} ${role}: block`);
      assert.ok(!/estimat|approx|demo|preliminary|fill/i.test(r.all.replace(/Estimated/g, "")), `${item.id} ${role}: no status or hedge words: ${r.all}`);
      assert.equal(await page.locator("[data-risk-block]").getAttribute("data-compact"), role === "Night" ? "true" : null, `${item.id} ${role}`);
      if (role === "PACU") {
        const real = meta.ebl && !/^not in this/i.test(meta.ebl);
        riskRows.push({ id: item.id, ...r, all: undefined });
        if (meta.fill?.ebl_ml != null && !real && r.mark === null && !(meta.record?.age_years < 16) && meta.record?.ebl_ml == null) assert.ok(new RegExp(`${meta.fill.ebl_ml} mL`).test(r.ebl ?? "") || r.mark !== null, `${item.id}: fill value shown`);
      }
    }
  }
  writeFileSync(join(work, "risk-table.json"), JSON.stringify(riskRows, null, 1));
  if (process.env.RISK_TABLE) writeFileSync(process.env.RISK_TABLE, JSON.stringify(riskRows, null, 1));
});
await check("RU2 a fill blood loss shows no mark; a note value shows OT NOTE; a spoken value shows HEARD", async () => {
  let fillSeen = 0, noteSeen = 0;
  for (const row of riskRows) {
    const meta = JSON.parse(readFileSync(join(priv, row.id, "meta.json"), "utf8"));
    const real = meta.ebl && !/^not in this/i.test(meta.ebl);
    if (meta.record?.age_years < 16) { assert.equal(row.ebl, null, `${row.id}: no blood loss cell and no fill for a child`); continue; }
    if (meta.record?.ebl_ml != null) { assert.equal(row.mark, "ot_note", `${row.id}: record value marked`); assert.ok(new RegExp(`^Blood loss ${meta.record.ebl_ml} mL`, "i").test(row.ebl), `${row.id}: ${row.ebl}`); noteSeen += 1; continue; }
    if (real) { assert.equal(row.mark, "ot_note", `${row.id}: note value marked`); assert.ok(new RegExp(`^Blood loss ${parseInt(meta.ebl, 10)} mL`, "i").test(row.ebl), `${row.id}: ${row.ebl}`); noteSeen += 1; }
    else if (meta.fill?.ebl_ml != null && row.mark === null) { assert.ok(row.ebl.includes(`${meta.fill.ebl_ml} mL`), row.ebl); fillSeen += 1; }
    if (row.mark === "heard") assert.ok(/mL/.test(row.ebl));
  }
  if (!fillSeen && !noteSeen && !riskRows.some((r) => r.mark)) assert.fail("no pack exercised a source");
});
await check("RU3 the SAS, SASA and mSAS cells add up from the parts shown", async () => {
  for (const row of riskRows) {
    const points = [row.ebl, row.map, row.hr].map((cell) => Number(/(\d+) points?$/.exec(cell ?? "")?.[1] ?? NaN));
    if (row.sas === null) continue; // under 16: no adult score (RR4 and the aged line are checked in WU1)
    const sas = /^Surgical Apgar Score\s*(\d+) \/ 10$/i.exec(row.sas ?? "");
    if (!sas) { assert.match(row.sas ?? "", /Not in this record/, row.id); continue; }
    assert.equal(points.reduce((a, b) => a + b, 0), Number(sas[1]), `${row.id}: parts add to the SAS`);
    assert.ok(/at \d\d:\d\d:\d\d/.test(row.map) && /at \d\d:\d\d:\d\d/.test(row.hr), `${row.id}: room-clock times`);
    const sasa = /(\d+) \/ 20/.exec(row.sasa ?? "");
    if (sasa) assert.ok(Number(sasa[1]) >= Number(sas[1]) && Number(sasa[1]) <= Number(sas[1]) + 10);
    const ms = /(\d+) \/ 10/.exec(row.msas ?? "");
    if (ms) assert.ok(Number(ms[1]) <= Number(sas[1]) && Number(ms[1]) >= Math.max(0, Number(sas[1]) - 4));
    assert.ok(row.band && row.band.startsWith("SAS "), `${row.id}: band`);
  }
});
await check("RU4 Night questions (how sick, risk, apgar, ICU, return to theatre) answer from the block, before pack text", async () => {
  for (const item of riskPacks) {
    await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
    if (item.id !== (await page.locator("#case-select option").first().getAttribute("value"))) await page.selectOption("#case-select", item.id);
    await page.getByRole("button", { name: "Night", exact: true }).click();
    await page.waitForSelector("[data-risk-block]", { timeout: 8000 });
    await page.waitForTimeout(600);
    const row = riskRows.find((entry) => entry.id === item.id);
    const ask = async (q) => { await page.getByPlaceholder("Ask the case record…").fill(q); await page.keyboard.press("Enter"); await page.waitForTimeout(400); return page.locator("p.text-sm.leading-6.text-zinc-200").first().textContent(); };
    const computed = /^Surgical Apgar Score\s*(\d+) \/ 10$/i.exec(row.sas ?? "");
    if (row.sas === null) { const kid = await ask("What is the risk?"); assert.ok(/^Patient aged \d+\. Adult scores not applied\./.test(kid), `${item.id}: ${kid}`); continue; }
    for (const q of ["How sick is this patient?", "What is the risk?", "What is the Apgar score?", "Any risk of ICU admission?", "Will the patient need to return to OT?", "chance of going back to theatre"]) {
      const answer = await ask(q);
      if (!computed) { if (!/ICU/.test(q)) assert.equal(answer.trim(), "Not in this record.", `${item.id}: ${q}`); continue; }
      if (/return|going back/.test(q)) {
        assert.ok(/Reoperation: AUC 0\.68 for this score in one 308-patient study \(Yakar 2023\)\./.test(answer), `${item.id}: ${q}: ${answer}`);
        assert.ok(new RegExp(`Time-adjusted score ${/(\d+) \/ 10/.exec(row.msas)?.[1] ?? "\\d+"} of 10`).test(answer), `${item.id}: ${answer}`);
      } else {
        assert.ok(new RegExp(`Surgical Apgar Score ${computed[1]} of 10`).test(answer), `${item.id}: ${q}: ${answer}`);
        if (!/ICU/.test(q) || !/planned before surgery/.test(answer)) assert.ok(/SAS \d-\d+/.test(answer), `${item.id}: band in the answer`);
      }
    }
  }
});
await check("RU5 the knee with no fill shows its blood loss from the note", async () => {
  const knee = riskRows.find((row) => /500 mL/.test(row.ebl ?? "") && row.mark === "ot_note");
  if (!knee) return; // no pack with a note value in this run
  const meta = JSON.parse(readFileSync(join(priv, knee.id, "meta.json"), "utf8"));
  assert.equal(meta.fill, undefined, "no fill on this pack");
  assert.ok(/Surgical Apgar Score\s*\d+ \/ 10/i.test(knee.sas));
});
await check("WU1 the unplanned ICU figure renders on PACU and Night for every pack with rows, with the screening line, the inputs that fed it and the inputs not in this record; the Night ICU question answers with it", async () => {
  const table = [];
  for (const item of riskPacks) {
    const record = JSON.parse(readFileSync(join(priv, item.id, "meta.json"), "utf8")).record ?? null;
    await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
    if (item.id !== (await page.locator("#case-select option").first().getAttribute("value"))) await page.selectOption("#case-select", item.id);
    await page.waitForTimeout(700);
    if (record?.age_years < 16) {
      // Under 16: no figure, the aged line, the Night risk question answers the same.
      for (const role of ["PACU", "Night"]) {
        await page.getByRole("button", { name: role, exact: true }).click(); await page.waitForTimeout(900);
        assert.equal(await page.locator("[data-wanderer]").count(), 0, `${item.id} ${role}: no Wanderer line`);
        assert.equal((await page.locator("[data-risk=aged]").innerText()).trim(), `Patient aged ${record.age_years}. Adult scores not applied.`);
        const text = await page.locator("[data-risk-block]").innerText();
        assert.ok(!/Surgical Apgar|SASA|Time-adjusted|58\.6|Wanderer|Screening/.test(text), `${item.id} ${role}: ${text}`);
      }
      await page.getByPlaceholder("Ask the case record…").fill("Any risk of ICU admission?"); await page.keyboard.press("Enter"); await page.waitForTimeout(400);
      const kid = await page.locator("p.text-sm.leading-6.text-zinc-200").first().textContent();
      assert.ok(kid.startsWith(`Patient aged ${record.age_years}. Adult scores not applied.`) && !/%|Surgical Apgar/.test(kid), kid);
      continue;
    }
    let figure = null;
    for (const role of ["PACU", "Night"]) {
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForSelector("[data-wanderer]", { timeout: 8000 });
      await page.waitForTimeout(900);
      const w = await page.evaluate(() => {
        const box = document.querySelector("[data-wanderer]");
        return { text: box.innerText.replace(/\s+/g, " "), p: box.querySelector("[data-wanderer-p]").innerText.trim(), threshold: box.querySelector("[data-wanderer-threshold]").innerText.trim(), inputs: [...box.querySelectorAll("[data-wanderer-input]")].map((n) => [n.getAttribute("data-wanderer-input"), n.innerText.replace(/\s+/g, " ").trim()]), missing: box.querySelector("[data-wanderer-missing]")?.innerText.trim() ?? null };
      });
      assert.ok(/^\d+\.\d %$/.test(w.p), `${item.id} ${role}: ${w.p}`);
      assert.equal(w.threshold, "Screening threshold 5 %");
      assert.ok(/Unplanned ICU admission \(Wanderer 2013\):/.test(w.text), w.text);
      assert.ok(w.inputs.length >= 3, `${item.id}: inputs listed`);
      assert.ok(w.missing && /^Not in this record: .*Emergency case/.test(w.missing), `${item.id}: ${w.missing}`); // pressors, blood and labs are listed only when no source states them (r17: the cranio and blend speech does)
      assert.ok(!/estimat|approx|demo|preliminary|fill/i.test(w.text), w.text);
      if (role === "PACU") figure = w.p; else assert.equal(w.p, figure, `${item.id}: same figure on both views`);
      if (role === "Night") table.push({ id: item.id, p: w.p, inputs: w.inputs, missing: w.missing });
    }
    await page.getByPlaceholder("Ask the case record…").fill("Any risk of ICU admission?"); await page.keyboard.press("Enter"); await page.waitForTimeout(400);
    const answer = await page.locator("p.text-sm.leading-6.text-zinc-200").first().textContent();
    if (record?.icu_planned) {
      assert.equal((await page.locator("[data-risk=icu-planned]").innerText()).trim(), "ICU admission planned before surgery", `${item.id}: planned line`);
      assert.ok(answer.startsWith("ICU admission was planned before surgery. ICU, Bed 2 from 22:59."), `${item.id}: ${answer}`);
      assert.ok(answer.includes(`${figure} predicted probability of unplanned ICU admission (Wanderer 2013); Screening threshold 5 %.`) && /Surgical Apgar Score \d+ of 10.* SASA \d+ of 20/.test(answer), `${item.id}: ${answer}`);
    } else assert.ok(answer.startsWith(`${figure} predicted probability of unplanned ICU admission (Wanderer 2013); Screening threshold 5 %.`), `${item.id}: ${answer}`);
  }
  if (process.env.RISK_TABLE) writeFileSync(process.env.RISK_TABLE.replace(/\.json$/, "-wanderer.json"), JSON.stringify(table, null, 1));
});
await check("R22-UI the planned-ICU packs read the corrected figure on PACU, Night and in the ICU answer (craniotomy 47.4 %, the blend 40.5 %); Night answers agree with the header and the block", async () => {
  let seen = 0;
  for (const item of riskPacks) {
    const meta = JSON.parse(readFileSync(join(priv, item.id, "meta.json"), "utf8"));
    const record = meta.record ?? null;
    if (!record?.icu_planned || record.age_years < 16) continue;
    seen += 1;
    const want = /crani/i.test(meta.procedure ?? "") ? "47.4 %" : "40.5 %";
    await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
    if (item.id !== (await page.locator("#case-select option").first().getAttribute("value"))) await page.selectOption("#case-select", item.id);
    await page.waitForTimeout(700);
    for (const role of ["PACU", "Night"]) {
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForSelector("[data-wanderer-p]", { timeout: 8000 }); await page.waitForTimeout(700);
      assert.equal((await page.locator("[data-wanderer-p]").first().innerText()).trim(), want, `${item.id} ${role}`);
    }
    const ask = async (q) => { await page.getByPlaceholder("Ask the case record…").fill(q); await page.keyboard.press("Enter"); await page.waitForTimeout(500); return (await page.locator("p.text-sm.leading-6.text-zinc-200").first().textContent()).trim(); };
    assert.ok((await ask("Is the patient going to ICU?")).includes(`${want} predicted probability`), `${item.id}: ICU answer`);
    assert.ok((await ask("What was the ASA?")).startsWith(`ASA ${record.asa}`), `${item.id}: ASA`);
    assert.equal(await ask("Was noradrenaline used?"), "Not in this record.", `${item.id}: pressors`);
    assert.ok(/^Red cell units: \d+/.test(await ask("How many units?")), `${item.id}: units`);
    assert.ok(/^Intra-operative labs: Yes/.test(await ask("Were any labs sent?")), `${item.id}: labs`);
    assert.ok(/Surgical Apgar Score \d+ of 10/.test(await ask("Is she likely to deteriorate?")), `${item.id}: deteriorate`);
  }
  assert.ok(seen > 0 || riskPacks.length === 0, "a planned-ICU pack is present");
});
if (process.env.UI_DEBUG) page.on("response", (r) => { if (r.status() === 404) console.log("404", r.url()); });
await page.route("**/fake/tiny.mp4", (route) => route.fulfill({ status: 200, contentType: "video/mp4", body: readFileSync(tiny) }));
const mock = (id, fn) => page.route(`**/api/cases/${id}`, async (route) => {
  const json = await (await route.fetch()).json();
  fn(json);
  await route.fulfill({ json });
});
const unmock = (id) => page.unroute(`**/api/cases/${id}`);
const noFilm = (j) => { j.media.fieldProxy = { available: false, url: "" }; j.media.fieldClips.forEach((c) => { c.available = false; }); j.availability.mediaField = false; j.availability.field = false; };
const withFilm = (j) => { j.media.fieldProxy = { available: true, url: "/fake/tiny.mp4" }; j.availability.mediaField = true; j.availability.field = true; };
const load = async (id = "sim-lap-chole") => {
  await page.goto(url, { waitUntil: "networkidle" });
  if (id !== "sim-lap-chole") await page.selectOption("#case-select", id);
  await page.waitForTimeout(700);
};

const player = () => page.locator("[data-player]").first();

await check("F4 lap text of all three role views equals the role-reductions baseline", async () => {
  await mock("sim-lap-chole", noFilm);
  const got = await lapRoleText(page, url);
  if (process.env.UPDATE_LAP_FIXTURE === "1") writeFileSync(join(root, "scripts/fixtures/lap-role-text.json"), `${JSON.stringify(got)}\n`);
  const base = JSON.parse(readFileSync(join(root, "scripts/fixtures/lap-role-text.json"), "utf8"));
  for (const role of Object.keys(base)) assert.deepEqual(got[role], base[role], `${role} view differs`);
  await unmock("sim-lap-chole");
});

await check("F5 no status labels or hedges on any surface, whatever manifest.flag says", async () => {
  const banned = /SIMULATED|PSEUDONYMIZED|REAL CASE|REAL FILM|CASE PACKAGE|NO FILM IN THIS DROP|not run on this film|not verified by a surgeon|Film read by|Chat is not part of the chart|Answers only from this case record/i;
  for (const flag of ["simulated", "pseudonymized", "real"]) {
    for (const film of [false, true]) {
      await mock("sim-lap-chole", (j) => { (film ? withFilm : noFilm)(j); j.manifest.flag = flag; });
      await load();
      if (film) await page.waitForSelector("video");
      for (const role of ["Surgeon", "PACU", "Night"]) {
        await page.getByRole("button", { name: role, exact: true }).click();
        await page.waitForTimeout(200);
        const body = (await page.locator("body").innerText()).replace(/^.*case-select.*$/gm, "");
        const hit = body.match(banned);
        assert.ok(!hit, `${flag}/${film ? "film" : "no film"}/${role}: ${hit?.[0]}`);
      }
      await unmock("sim-lap-chole");
    }
  }
});

await check("F3 captions need film: none without film; no model line with film; placeholder never shown", async () => {
  await mock("sim-lap-chole", noFilm);
  await load();
  assert.equal(await page.locator('button:has-text("CC")').first().isDisabled(), true, "CC disabled without film");
  assert.equal(await page.locator("[data-caption-model]").count(), 0);
  assert.ok(!(await page.locator("body").innerText()).includes("Film read by"));
  await unmock("sim-lap-chole");
  for (const [model] of [
    ["Gemini 3.8 Flash", "Captions · Gemini 3.8 Flash"],
    [null, null],
    ["placeholder-demo", null],
  ]) {
    await mock("sim-lap-chole", (j) => { withFilm(j); j.captions.model = model; });
    await load();
    await page.waitForSelector("video");
    const cc = page.locator('button:has-text("CC")').first();
    assert.equal(await cc.isDisabled(), false, "CC enabled with film");
    await cc.click();
    // The model that wrote the captions is not named on screen, whatever the pack says.
    assert.equal(await page.locator("[data-caption-model]").count(), 0, "no model line");
    assert.ok(!(await page.locator("body").innerText()).includes("Captions ·"), "no model line in the text");
    assert.ok(await page.getByText(/Dissecting dense omental/).first().isVisible(), "caption shown over film");
    assert.ok(!(await page.locator("body").innerText()).includes("placeholder-demo"));
    await unmock("sim-lap-chole");
  }
  // lap with its real captions file and no film: nothing says "placeholder-demo" in any role
  await mock("sim-lap-chole", noFilm);
  await load();
  for (const role of ["Surgeon", "PACU", "Night"]) {
    await page.getByRole("button", { name: role, exact: true }).click();
    assert.ok(!(await page.locator("body").innerText()).includes("placeholder-demo"), role);
  }
  await unmock("sim-lap-chole");
});

await check("F1 vitals tiles: em dash in a hole and ahead of the first sample, never a future value", async () => {
  const rows = [];
  for (let t = 0; t <= 15 * 60000; t += 5000) rows.push({ t, hr: 70, sys: null, dia: null, spo2: 98, etco2: 35, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null });
  for (let t = 35 * 60000; t <= 36 * 60000; t += 5000) rows.push({ t, hr: 72, sys: null, dia: null, spo2: 97, etco2: 34, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null });
  await mock("sim-lap-chole", (j) => { noFilm(j); j.physio = rows; });
  await load();
  const tiles = async (ms) => {
    await page.locator('input[aria-label="Case time"]').first().fill(String(ms));
    await page.waitForTimeout(150);
    return (await player().locator("[data-vitals-tiles]").innerText()).replace(/\s+/g, " ");
  };
  assert.match(await tiles(25 * 60000), /HR — .*SpO₂ — EtCO₂ —/, "mid-hole");
  assert.match(await tiles(35 * 60000 - 1000), /HR — .*SpO₂ — EtCO₂ —/, "1 s before the next sample");
  assert.match(await tiles(35 * 60000), /HR 72 .*SpO₂ 97% EtCO₂ 34/, "at the sample");
  assert.match(await tiles(15 * 60000 + 20000), /HR 70 .*SpO₂ 98% EtCO₂ 35/, "20 s after the last sample");
  assert.match(await tiles(15 * 60000 + 31000), /HR — .*SpO₂ — EtCO₂ —/, "31 s after");
  await unmock("sim-lap-chole");
});

await check("F2 trace path is broken across a gap with no rows", async () => {
  const rows = [];
  for (let t = 0; t <= 100000; t += 2000) rows.push({ t, hr: 70, sys: null, dia: null, spo2: 98, etco2: 35, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null });
  for (let t = 200000; t <= 300000; t += 2000) rows.push({ t, hr: 72, sys: null, dia: null, spo2: 97, etco2: 34, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null });
  await mock("sim-lap-chole", (j) => { noFilm(j); j.physio = rows; });
  await load();
  await page.locator('input[aria-label="Case time"]').first().fill("150000");
  await page.waitForTimeout(150);
  const green = await player().locator('path[stroke="#68d391"]').first().getAttribute("d");
  assert.equal((green.match(/M/g) ?? []).length, 2, green.slice(0, 80));
  await unmock("sim-lap-chole");
});

await check("F10 + text_en: flags only as a dot; English main line with original beneath", async () => {
  await mock("track-a", (j) => {
    j.availability.transcript = true;
    j.transcript = [
      { id: "a1", t_rel_ms: 0, role: "speaker_0", text: "नमस्ते घाव", text_en: "hello wound", lang: "hi", flags: ["roof_empty", "low_conf_vad", "run_collapsed"] },
      { id: "a2", t_rel_ms: 5000, role: "speaker_1", text: "plain english line", flags: ["loop"] },
      { id: "a3", t_rel_ms: 9000, role: "unknown", text: "last line" },
    ];
  });
  await load("track-a");
  const pane = page.locator("[data-transcript-pane]");
  const text = await pane.innerText();
  for (const raw of ["roof_empty", "low_conf_vad", "run_collapsed", "roof empty"]) assert.ok(!text.includes(raw), raw);
  assert.ok(!/low confidence|loop/i.test(text), "no flag words");
  assert.equal(await pane.locator('[data-flag="hidden"]').count(), 2, "one dot per flagged line");
  assert.equal(await pane.locator('[data-flag="hidden"]').first().getAttribute("title"), "Capture note");
  const first = pane.locator("[data-line=a1]");
  assert.ok(/^(\d\d:\d\d:\d\d|T\+0:00)/.test(await first.innerText()) && (await first.innerText()).includes("hello wound"));
  assert.equal(await first.locator("[data-original]").innerText(), "नमस्ते घाव");
  assert.equal(await pane.locator("[data-line=a2] [data-original]").count(), 0, "no text_en: original only");
  assert.ok((await pane.locator("[data-line=a2]").innerText()).includes("plain english line"));
  await unmock("track-a");
});

await check("O1 trace: mixed cadence stays drawn; lone samples are dots", async () => {
  const blank = { hr: 80, sys: null, dia: null, spo2: 96, etco2: 35, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null };
  const rows = [];
  for (let t = 0; t < 120000; t += 1000) rows.push({ t, ...blank });
  for (let t = 120000; t <= 600000; t += 10000) rows.push({ t, ...blank });
  rows.push({ t: 900000, ...blank });
  await mock("sim-lap-chole", (j) => { noFilm(j); j.physio = rows; });
  await load();
  await page.locator('input[aria-label="Case time"]').first().fill("400000");
  await page.waitForTimeout(200);
  const green = await player().locator('path[stroke="#68d391"]').first().getAttribute("d");
  assert.ok((green.match(/L/g) ?? []).length > 10, green.slice(0, 80));
  assert.equal((green.match(/M/g) ?? []).length, 1, "one continuous run in view");
  await page.locator('input[aria-label="Case time"]').first().fill("900000");
  await page.waitForTimeout(200);
  const lone = await player().locator('path[stroke="#68d391"]').first().getAttribute("d");
  assert.ok(/h0/.test(lone), `lone sample drawn as a dot: ${lone}`);
  await unmock("sim-lap-chole");
});

await check("O2 a clip that fails to load is no film: CC disabled, no Captions line", async () => {
  await page.route("**/fake/bad.mp4", (route) => route.fulfill({ status: 200, contentType: "video/mp4", body: "not a video" }));
  await mock("sim-lap-chole", (j) => { j.media.fieldProxy = { available: true, url: "/fake/bad.mp4" }; j.availability.mediaField = true; j.availability.field = true; });
  await load();
  await page.waitForSelector("[data-film-empty]", { state: "attached" });
  assert.equal(await page.locator('button:has-text("CC")').first().isDisabled(), true, "CC disabled");
  assert.equal(await page.locator("[data-caption-model]").count(), 0);
  assert.ok(!(await page.locator("body").innerText()).includes("Captions ·"));
  await unmock("sim-lap-chole");
});

await check("O3 empty or whitespace text_en is absent in the transcript", async () => {
  await mock("track-a", (j) => {
    j.availability.transcript = true;
    j.transcript = [
      { id: "b1", t_rel_ms: 0, role: "speaker_0", text: "first original", text_en: "", flags: [] },
      { id: "b2", t_rel_ms: 5000, role: "speaker_1", text: "second original", text_en: "   ", flags: [] },
    ];
  });
  await load("track-a");
  const pane = page.locator("[data-transcript-pane]");
  for (const id of ["b1", "b2"]) {
    const row = pane.locator(`[data-line=${id}]`);
    assert.ok((await row.innerText()).includes("original"), id);
    assert.equal(await row.locator("[data-original]").count(), 0, id);
  }
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.locator('input[aria-label="Case time"]').first().fill("1000");
  await page.waitForTimeout(200);
  assert.ok((await page.locator("body").innerText()).includes("first original"), "Even Scribe line");
  await unmock("track-a");
});

await check("O4 + Night: heading follows film; generic questions when the pack has none", async () => {
  await mock("track-a", (j) => { j.role = { ...(j.role ?? {}), quick_questions: undefined }; });
  await load("track-a");
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal((await page.locator("main h1").first().innerText()).trim(), "Case timeline and case record chat");
  const buttons = page.locator("section:has-text('Night queries') button.min-h-11");
  assert.deepEqual((await buttons.allInnerTexts()).map((t) => t.trim()), ["Was a Time Out done?", "Any alarms?", "What was said about blood loss?", "What was said about the drain?", "What antibiotics were mentioned?", "Any capture gaps?"]);
  assert.ok(!(await page.locator("section:has-text('Night queries')").first().innerText()).includes("Not in this pack"));
  for (let i = 0; i < 6; i += 1) {
    await buttons.nth(i).click();
    const text = await page.locator("section:has-text('Night queries')").first().innerText();
    assert.ok(/Source spans|Not in this record\./.test(text), `question ${i}`);
  }
  await unmock("track-a");
  await load();
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  await mock("sim-lap-chole", withFilm);
  await load();
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal((await page.locator("main h1").first().innerText()).trim(), "Operation film and grounded assistant");
  await unmock("sim-lap-chole");
  // D7: a film pack whose film is not available reads like a timeline
  await mock("sim-lap-chole", noFilm);
  await load();
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal((await page.locator("main h1").first().innerText()).trim(), "Case timeline and case record chat");
  await unmock("sim-lap-chole");
});

// ---- clinical view
const tagged = [
  ["c1", 10000, "clinical", "consent", "consent line one"],
  ["n1", 20000, "social", "other", "chat about lunch"],
  ["c2", 30000, "clinical", "consent", "consent line two"],
  ["k1", 40000, "coordination", "other", "pass the tray"],
  ["c3", 50000, "clinical", "counts", "counts are correct"],
  ["z1", 60000, "noise", "other", "static"],
  ["c4", 70000, "clinical", "consent", "back to consent"],
  ["u1", 80000, "untagged", "other", "unsure words"],
  ["t1", 90000, "teaching", "other", "teaching aside"],
].map(([id, t, kind, topic, text]) => ({ id, t_rel_ms: t, t_end_ms: t + 3000, role: "speaker_0", text, kind, clinical_topic: topic, flags: [] }));
await check("A tagged transcript: Clinical by default with topic headings; All speech shows every line", async () => {
  await mock("track-a", (j) => { j.availability.transcript = true; j.transcript = tagged; });
  await load("track-a");
  const pane = page.locator("[data-transcript-pane]");
  const control = page.locator("[data-speech-control]");
  assert.equal((await control.locator('[data-view="clinical"]').innerText()).replace(/\s+/g, " "), "Clinical · 4");
  assert.equal((await control.locator('[data-view="all"]').innerText()).replace(/\s+/g, " "), "All speech · 9");
  assert.equal(await control.locator('[data-view="clinical"]').getAttribute("aria-pressed"), "true");
  assert.equal(await pane.locator("[data-line]").count(), 4, "default shows the 4 clinical lines");
  assert.deepEqual(await pane.locator("[data-line]").evaluateAll((n) => n.map((e) => e.getAttribute("data-line"))), ["c1", "c2", "c3", "c4"]);
  assert.deepEqual((await pane.locator("[data-topic]").allInnerTexts()).map((t) => t.toLowerCase()), ["consent", "counts", "consent"], "one heading per topic run");
  assert.equal(await pane.locator("[data-kind-word]").count(), 0);
  await control.locator('[data-view="all"]').click();
  assert.equal(await pane.locator("[data-line]").count(), 9);
  assert.equal(await pane.locator("[data-topic]").count(), 0);
  assert.deepEqual((await pane.locator("[data-kind-word]").allInnerTexts()).map((t) => t.trim().toLowerCase()), ["social", "coordination", "noise", "teaching"], "muted kind word on non-clinical lines, none on clinical or untagged");
  assert.equal(await pane.locator("[data-line=c1] [data-kind-word]").count(), 0);
  await control.locator('[data-view="clinical"]').click();
  await pane.locator("[data-line=c3]").click();
  assert.equal(await page.locator('input[aria-label="Case time"]').first().inputValue(), "50000", "a clinical line seeks");
  await unmock("track-a");
});
await check("A speech lane draws clinical lines brighter in both views; the Scribe line follows the view", async () => {
  await mock("track-a", (j) => { j.availability.transcript = true; j.transcript = tagged; });
  await load("track-a");
  const lane = page.locator("[data-lane=SPEECH]");
  for (const view of ["clinical", "all"]) {
    await page.locator(`[data-speech-control] [data-view="${view}"]`).click();
    assert.equal(await lane.locator('button[data-clinical="true"].bg-emerald-200').count(), 4, view);
    assert.equal(await lane.locator('button[data-clinical="false"].bg-emerald-900').count(), 5, view);
  }
  await page.locator('input[aria-label="Case time"]').first().fill("62000");
  await page.waitForTimeout(150);
  await page.locator('[data-speech-control] [data-view="clinical"]').click();
  const scribe = async () => (await page.locator("text=Even Scribe").first().locator("..").innerText()).replace(/\s+/g, " ");
  assert.ok((await scribe()).includes("counts are correct") && !(await scribe()).includes("static"), `clinical: ${await scribe()}`);
  await page.locator('[data-speech-control] [data-view="all"]').click();
  assert.ok((await scribe()).includes("static"), `all: ${await scribe()}`);
  await unmock("track-a");
});
await check("A an untagged transcript has no control and behaves as before", async () => {
  await mock("track-a", (j) => { j.availability.transcript = true; j.transcript = tagged.map((line) => ({ id: line.id, t_rel_ms: line.t_rel_ms, t_end_ms: line.t_end_ms, role: line.role, text: line.text, flags: [] })); });
  await load("track-a");
  assert.equal(await page.locator("[data-speech-control]").count(), 0);
  assert.equal(await page.locator("[data-transcript-pane] [data-line]").count(), 9);
  assert.equal(await page.locator("[data-lane=SPEECH] button[data-clinical]").count(), 0);
  await unmock("track-a");
});

if (haveTkr) {
  const api = await (await fetch(`${url}/api/cases/${TKR}`)).json();
  const flat = (text) => text.replace(/\s+/g, " ");
  await check("B TKR: PACU, Surgeon and Night views draw every section the pack carries; nothing says Not in this pack", async () => {
    await load(TKR);
    const role = api.role;
    const need = {
      Surgeon: [...role.orders_placed, ...role.room_record.map((r) => r.text), role.pac.airway, role.pac.allergies, role.pac.comorbidities, role.safety_record, "Spoken spans", ...api.clips.slice(0, 2).map((c) => c.title)],
      PACU: [...role.orders_now, ...role.pacu_watch, ...role.what_changed.map((r) => r.text), role.what_changed_subtitle, role.pac.airway, "Spoken spans"],
      Night: [role.night_rail.orders, role.night_rail.story, role.night_rail.pac, ...role.quick_questions, ...api.clips.slice(0, 2).map((c) => c.title)],
    };
    for (const [name, strings] of Object.entries(need)) {
      await page.getByRole("button", { name, exact: true }).click();
      await page.waitForTimeout(400);
      const body = flat(await page.locator("main").innerText());
      assert.ok(!/Not in this pack/i.test(body), `${name} reads Not in this pack`);
      for (const text of strings) assert.ok(body.includes(flat(text)), `${name} is missing: ${text.slice(0, 40)}`);
    }
  });
  await check("A TKR: default clinical lines equal the tagged clinical count; All speech shows every line", async () => {
    await load(TKR);
    const clinical = api.transcript.filter((l) => l.kind === "clinical").length;
    assert.ok(clinical > 0 && clinical < api.transcript.length);
    const pane = page.locator("[data-transcript-pane]");
    assert.equal(await pane.locator("[data-line]").count(), clinical);
    assert.equal(flat(await page.locator('[data-view="clinical"]').innerText()), `Clinical · ${clinical}`);
    assert.equal(flat(await page.locator('[data-view="all"]').innerText()), `All speech · ${api.transcript.length}`);
    await page.locator('[data-view="all"]').click();
    assert.equal(await pane.locator("[data-line]").count(), api.transcript.length);
    await page.locator('[data-view="clinical"]').click();
    const first = api.transcript.find((l) => l.kind === "clinical");
    await pane.locator(`[data-line="${first.id}"]`).click();
    assert.ok(Math.abs(Number(await page.locator('input[aria-label="Case time"]').first().inputValue()) - first.t_rel_ms) <= 1000, "seeks (slider steps are 1 s; rounding to the second is allowed)");
  });
  await check("C TKR no-film vitals: trace runs on 10 s rows, tiles read, alarms lane seeks", async () => {
    await load(TKR);
    assert.equal(api.alarms.length, 2);
    const lane = page.locator("[data-lane=ALARMS]");
    assert.equal(await lane.locator("button").count(), api.alarms.length);
    for (const alarm of api.alarms) {
      await lane.locator(`button[aria-label^="Seek to"]`).nth(api.alarms.indexOf(alarm)).click();
      await page.waitForTimeout(200);
      assert.ok(Math.abs(Number(await page.locator('input[aria-label="Case time"]').first().inputValue()) - alarm.t_start) <= 1000);
      const tiles = flat(await player().locator("[data-vitals-tiles]").innerText());
      assert.match(tiles, /HR \d+/, tiles);
      assert.match(tiles, /SpO₂ \d+%/, tiles);
      const green = await player().locator('path[stroke="#68d391"]').first().getAttribute("d");
      assert.ok((green.match(/L/g) ?? []).length > 20, "HR drawn as a line across 10 s rows");
      assert.equal((green.match(/M/g) ?? []).length, 1, "one run");
    }
    assert.ok((await page.locator("body").innerText()).includes("NIBP"), "cuff label");
  });
}

// ---- demo-ui-fix (A2 A10 B C)
const FIX = "role-fixture";
const flat = (text) => text.replace(/\s+/g, " ");
const CASE_IDS = ["sim-lap-chole", "track-a", FIX, "wave-fixture", ...realPacks.map((item) => item.id)];
const ROLE_NAMES = ["Surgeon", "PACU", "Night"];
await check("A2 no sideways scroll at 390x844 on any case or view, Even Scribe line included", async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  for (const id of CASE_IDS) {
    await p.goto(url, { waitUntil: "networkidle" });
    if (id !== "sim-lap-chole") await p.selectOption("#case-select", id);
    await p.waitForTimeout(600);
    for (const role of ROLE_NAMES) {
      await p.getByRole("button", { name: role, exact: true }).click();
      await p.waitForTimeout(300);
      const lane = p.locator("[data-lane=SPEECH] button");
      for (const mark of [-1, 1, 9]) { // untouched, a long line, the long last line
        const count = await lane.count();
        if (mark >= 0 && count > mark) { await lane.nth(mark).evaluate((el) => el.click()); await p.waitForTimeout(300); }
        const width = await p.evaluate(() => document.documentElement.scrollWidth);
        assert.equal(width, 390, `${id}/${role}/mark ${mark} scrollWidth ${width}`);
      }
    }
  }
  await ctx.close();
});
await check("C roles: lines carry theatre roles, speaker_N/unknown/empty carry none, no gap; NOW line and select", async () => {
  await load(FIX);
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  await page.locator('[data-view="all"]').click();
  const rows = page.locator("[data-transcript-pane] [data-line]");
  assert.equal(await rows.count(), 10);
  const want = ["Surgeon", "Assistant", "Anaesthetist", "Scrub nurse", "Circulating nurse", "Technician", "Patient", "", "", ""];
  for (let i = 0; i < want.length; i += 1) {
    const text = flat(await rows.nth(i).innerText());
    if (want[i]) assert.ok(text.toUpperCase().includes(want[i].toUpperCase()), `row ${i}: ${text}`);
    else assert.ok(!/speaker|unknown/i.test(text), `row ${i}: ${text}`);
  }
  assert.ok(!/speaker \d|unknown/i.test(await page.locator("main").innerText()), "no speaker numbers anywhere");
  await page.locator("[data-lane=SPEECH] button").nth(0).evaluate((el) => el.click());
  await page.waitForTimeout(300);
  assert.match(flat(await page.locator("main").innerText()), /Surgeon NOW ?Fixture line 0/i);
  await page.locator("[data-lane=SPEECH] button").nth(9).evaluate((el) => el.click());
  await page.waitForTimeout(300);
  const now = flat(await page.locator("main").innerText());
  assert.ok(/NOW ?Fixture line 9/.test(now), "unlabelled NOW line");
  assert.ok(!/(Surgeon|Assistant|Patient|Speaker \d|Unknown) NOW ?Fixture line 9/i.test(now));
  const fit = await page.evaluate(() => {
    const select = document.querySelector("#case-select");
    const style = getComputedStyle(select);
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const text = select.selectedOptions[0].textContent;
    return { need: ctx.measureText(text).width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 12, have: select.getBoundingClientRect().width, title: select.title, text };
  });
  assert.ok(fit.have >= fit.need, `select ${fit.have}px for ${Math.round(fit.need)}px: ${fit.text}`);
  assert.ok(fit.title.includes("Role fixture"), "select has a title");
});
await check("A10 Clinical / All choice survives a role switch; a pack with no clinical lines opens on All", async () => {
  await load(FIX);
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator("[data-transcript-pane] [data-line]").count(), 3, "opens on Clinical");
  await page.locator('[data-view="all"]').click();
  for (const role of ["Surgeon", "Night"]) {
    await page.getByRole("button", { name: role, exact: true }).click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-view="all"]').first().getAttribute("aria-pressed"), "true", `${role} keeps All`);
  }
  await page.locator('[data-view="clinical"]').click();
  await page.getByRole("button", { name: "PACU", exact: true }).click();
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-view="clinical"]').first().getAttribute("aria-pressed"), "true", "keeps Clinical");
  await mock(FIX, (j) => { j.transcript.forEach((l) => { l.kind = "chatter"; }); });
  await load(FIX);
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-view="all"]').first().getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("[data-transcript-pane] [data-line]").count(), 10);
  await unmock(FIX);
});
await check("B no flag words on transcript lines; capture-note dot stays; hedge sublines gone", async () => {
  await load(FIX);
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  const pane = page.locator("[data-transcript-pane]");
  assert.ok(!/low confidence|loop/i.test(await pane.innerText()));
  assert.ok(await pane.locator('[title="Capture note"]').count() >= 1);
  for (const role of ROLE_NAMES) {
    await page.getByRole("button", { name: role, exact: true }).click();
    await page.waitForTimeout(250);
    assert.ok(!/Rule-derived|Extractive reduction|Scheduled chips remain/i.test(await page.locator("main").innerText()), role);
  }
  await load();
  await page.getByRole("button", { name: "PACU", exact: true }).click();
  assert.ok(!(await page.locator("main").innerText()).includes("Rule-derived"));
});
await check("B wide regex over text, title, aria-label, alt, placeholder: 4 cases x 3 views x 1440/390", async () => {
  const wide = /pseudo|simulat|synthetic|generated|spoof|fake|demo|draft|unverified|not verified|low confidence|rule-derived|internal|real case|withheld|gateway|speaker[ _]\d|\bunknown\b/i;
  const hits = new Set();
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const ctx = await browser.newContext({ viewport: size });
    const p = await ctx.newPage();
    for (const id of CASE_IDS) {
      await p.goto(url, { waitUntil: "networkidle" });
      if (id !== "sim-lap-chole") await p.selectOption("#case-select", id);
      await p.waitForTimeout(500);
      for (const role of ROLE_NAMES) {
        await p.getByRole("button", { name: role, exact: true }).click();
        await p.waitForTimeout(250);
        const text = await p.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll("[title],[aria-label],[alt],[placeholder]")].flatMap((n) => [n.getAttribute("title"), n.getAttribute("aria-label"), n.getAttribute("alt"), n.getAttribute("placeholder")])].join("\n"));
        for (const line of text.split("\n")) { const m = line.match(wide); if (m) hits.add(`${m[0].toLowerCase()} @ ${id}/${role}/${size.width}: ${line.trim().slice(0, 60)}`); }
      }
    }
    await ctx.close();
  }
  const rest = [...hits];
  if (hits.size) console.log(`  wide-regex hits left: ${[...hits].join(" | ")}`);
  assert.deepEqual(rest, []);
});

// ---- round 2 (3a 3b 3c 4)
const seekTime = async () => Number(await page.locator('input[aria-label="Case time"]').first().inputValue());
await check("3a NOW line follows the span holding the clock, never a future line", async () => {
  await load(FIX);
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.locator('[data-view="all"]').click();
  const marks = page.locator("[data-lane=SPEECH] button");
  await marks.nth(1).evaluate((el) => el.click()); // t = 90 s: line 1 holds the clock (90-95 s)
  await page.waitForTimeout(300);
  assert.match(flat(await page.locator("main").innerText()), /Assistant NOW ?Fixture line one/i);
  await page.locator('input[aria-label="Case time"]').first().fill("89000");
  await page.waitForTimeout(300);
  const now = flat(await page.locator("p:has-text('NOW')").first().innerText());
  assert.ok(!/Fixture line one/.test(now), `line 1 starts at 90 s, so it is not shown at 89 s: ${now.slice(0, 60)}`);
  assert.match(now, /Surgeon NOW ?Fixture line 0/i);
});
await check("3b films with a transcript get the Clinical / All pane; a line seeks the shared clock", async () => {
  await load(); // lap kind is film; no media in this folder, the pane must not depend on it
  const lapPane = page.locator("[data-transcript-pane]").first();
  assert.ok(await lapPane.locator("[data-line]").count() > 0, "lap pane has lines");
  const lapApi = await (await fetch(`${url}/api/cases/sim-lap-chole`)).json();
  const lastLine = lapApi.transcript.at(-1);
  await lapPane.locator(`[data-line="${lastLine.id}"]`).click();
  await page.waitForTimeout(400);
  assert.ok(Math.abs(await seekTime() - lastLine.t_rel_ms) < 5000, `lap seek moved the clock to ${await seekTime()}, line at ${lastLine.t_rel_ms}`);
  if (haveOpen) {
    await load(OPEN);
    await page.getByRole("button", { name: "Night", exact: true }).click();
    await page.waitForTimeout(500);
    assert.ok(await page.locator("video").count() > 0, "open pack has film");
    const pane = page.locator("[data-transcript-pane]").first();
    const count = await pane.locator("[data-line]").count();
    assert.ok(count > 0, "open pane has lines");
    const first = pane.locator("[data-line]").nth(Math.min(2, count - 1));
    const before = await seekTime();
    await first.click();
    await page.waitForTimeout(400);
    assert.notEqual(await seekTime(), before, "open seek moved the clock");
    const tiles = flat(await player().locator("[data-vitals-tiles]").innerText());
    assert.match(tiles, /HR/);
  }
});
await check("3c traces are scaled to the data, not clamped; EtCO2 trace and alarm band", async () => {
  await mock(FIX, (j) => { (j.physio ?? []).forEach((r) => { if (r.t <= 600000) r.hr = Math.round(50 + 80 * (Math.min(r.t, 180000) / 180000)); }); });
  await load(FIX);
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.locator("[data-lane=SPEECH] button").nth(0).evaluate((el) => el.click()); // 60 s: window 0-180 s... 
  await page.waitForTimeout(300);
  const green = await player().locator('path[stroke="#68d391"]').first().getAttribute("d");
  const ys = new Set([...green.matchAll(/[ML]([\d.]+),(-?[\d.]+)/g)].map((m) => m[2]));
  assert.ok(ys.size >= 60, `HR spans ${ys.size} distinct heights (a clamped trace flattens above 84)`);
  await unmock(FIX);
  await load(FIX);
  await page.getByRole("button", { name: "Night", exact: true }).click();
  assert.equal(await player().locator('[data-trace="etco2"]').count(), 1, "EtCO2 trace");
  assert.match(flat(await player().locator("[data-vitals-tiles]").innerText()), /EtCO₂/);
  // The alarm may sit in a count chip now: open chips until a row for it shows.
  if (await page.locator('[data-lane=ALARMS] button[aria-label*="EtCO2"]').count()) await page.locator('[data-lane=ALARMS] button[aria-label*="EtCO2"]').first().evaluate((el) => el.click());
  else {
    const chips = page.locator("[data-lane=ALARMS] [data-alarm-cluster]");
    for (let i = 0; i < await chips.count(); i += 1) {
      await chips.nth(i).evaluate((el) => el.click());
      const row = page.locator('[data-alarm-row][title*="EtCO2"]');
      if (await row.count()) { await row.first().evaluate((el) => el.click()); break; }
    }
  }
  await page.waitForTimeout(300);
  const band = player().locator('rect[data-alarm-band][fill="#fcd34d"]');
  assert.ok(await band.count() >= 1, "EtCO2 alarm shades the EtCO2 trace");
  await mock("track-a", (j) => { (j.physio ?? []).forEach((r) => { r.etco2 = null; }); });
  await load("track-a");
  assert.equal(await player().locator('[data-trace="etco2"]').count(), 0, "no EtCO2 trace without values");
  await unmock("track-a");
  await load("track-a");
  assert.equal(await player().locator('[data-trace="etco2"]').count(), 1, "track-a carries EtCO2 values");
});
await check("4 milestones: PROCESS marks with labels, room record rows, procedure time from the room clock", async () => {
  await load(FIX);
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  const marks = page.locator("[data-lane=PROCESS] button");
  const titles = await marks.evaluateAll((els) => els.map((el) => el.title));
  for (const label of ["Patient on the table.", "Draped.", "Table empty."]) assert.ok(titles.some((t) => t.includes(label)), `PROCESS mark: ${label}`);
  await page.getByRole("button", { name: "Surgeon", exact: true }).click();
  await page.waitForTimeout(300);
  const surgeon = flat(await page.locator("main").innerText());
  assert.ok(surgeon.includes("Patient on the table.") && surgeon.includes("Table empty."), "room record rows");
  assert.ok(/Procedure time 08:13–09:18/i.test(surgeon), surgeon.match(/Procedure time.{0,30}/)?.[0]);
  await mock(FIX, (j) => { j.milestones = []; });
  await load(FIX);
  await page.getByRole("button", { name: "Surgeon", exact: true }).click();
  assert.ok(!/Procedure time 08:13–09:18/i.test(flat(await page.locator("main").innerText())), "no milestones, no room-clock time");
  await unmock(FIX);
});
if (haveOpen) await check("open media: every field clip URL answers 200", async () => {
  const api = await (await fetch(`${url}/api/cases/${OPEN}`)).json();
  assert.ok(api.media.fieldClips.length > 0);
  for (const clip of api.media.fieldClips) {
    const res = await fetch(`${url}${clip.url}`);
    assert.equal(res.status, 200, clip.url);
    await res.body?.cancel();
  }
});
// ---- note agent: sheet-driven, seeded notes
const agent = () => page.locator("[data-note-agent]");
const surgeon = async (id, fresh = false) => {
  if (fresh) await page.evaluate(() => sessionStorage.clear());
  await load(id);
  await page.getByRole("button", { name: "Surgeon", exact: true }).click();
  await page.waitForTimeout(500);
};
const marks = async () => (await agent().locator("[data-source-mark]").evaluateAll((nodes) => nodes.map((node) => node.textContent.trim())));
const caseTime = async () => Number(await page.locator('input[aria-label="Case time"]').first().inputValue());
const REMOVED = /LOCAL LISTEN MATCHING|TYPE FALLBACK|COMMIT ONE PAUSE|Gateway-assisted|no beat sheet/i;

await check("N1 seeded pack opens already written: more than 8 sentences, none says Not yet stated, only the source words", async () => {
  await surgeon("seeded-note");
  assert.equal(await agent().count(), 1);
  const lines = await agent().locator("[data-note-line]").count();
  assert.ok(lines > 8, `${lines} sentences`);
  const text = await agent().innerText();
  assert.ok(!/not yet stated/i.test(text), "Not yet stated");
  assert.ok(!REMOVED.test(text), text.match(REMOVED)?.[0]);
  assert.ok(!/generated|simulated|unverified/i.test(text));
  assert.ok(!/\bdraft\b/i.test(text), "no draft badge");
  assert.equal(await agent().getByText("signed", { exact: true }).count(), 0, "no badge before signing");
  const words = new Set(await marks());
  for (const word of words) assert.ok(["OT note", "Heard", "Film", "Monitor"].includes(word), word);
  assert.ok(words.has("OT note") && words.has("Heard") && words.has("Film") && words.has("Monitor"), [...words].join());
  const orders = agent().locator("[data-note-line][data-source=none]");
  assert.ok(await orders.count() >= 1, "an item that cites nothing");
  assert.equal(await orders.locator("[data-source-mark]").count(), 0, "no mark on an item that cites nothing");
  assert.equal(await agent().locator("[data-note-line][data-source=monitor] [data-source-mark]").first().textContent(), "Monitor");
  assert.ok(await page.getByRole("button", { name: /Talk operative note/ }).isVisible(), "listening control stays");
  assert.equal(await page.locator("#note-pause").count(), 1, "typing control stays");
});
await check("N2 clicking a Heard or Film sentence moves the case clock to its cite time", async () => {
  await surgeon("seeded-note");
  for (const source of ["heard", "film"]) {
    const line = agent().locator(`[data-note-line][data-source=${source}][data-seek]`).first();
    const t = Number(await line.getAttribute("data-seek"));
    assert.ok(t > 0);
    await page.locator('input[aria-label="Case time"]').first().fill("0");
    await line.click();
    await page.waitForTimeout(250);
    assert.equal(await caseTime(), Math.round(t / 1000) * 1000, source);
  }
  assert.equal(await agent().locator("[data-note-line][data-source=ot_note][data-seek]").count(), 0, "OT note sentences carry no cite time");
});
await check("N3 two differing values show on one reconcile row; Sign is blocked until one is picked, then signs", async () => {
  await surgeon("seeded-note");
  const row = agent().locator("[data-reconcile]");
  assert.equal(await row.count(), 1);
  assert.equal(await row.locator("[data-pick]").count(), 2);
  const sign = agent().getByRole("button", { name: /^Sign$/ });
  assert.equal(await sign.isDisabled(), true, "unpicked row blocks Sign");
  const before = await agent().locator("[data-note-line]").count();
  await row.locator("[data-pick]").first().click();
  await page.waitForTimeout(500);
  assert.equal(await agent().locator("[data-reconcile]").count(), 0);
  assert.equal(await agent().locator("[data-note-line]").count(), before + 1, "the picked sentence joins the note");
  assert.equal(await sign.isDisabled(), false);
  await sign.click();
  await page.waitForTimeout(600);
  assert.equal(await agent().getByText("signed", { exact: true }).count(), 1, "signed badge after signing");
  assert.equal(await page.locator("#note-pause").count(), 0);
  // the server refuses a sign with an unpicked row
  const refused = await fetch(`${url}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "sign", sessionId: "check-fresh-session", caseId: "seeded-note-e" }) });
  assert.equal(refused.status, 409);
});
await check("N4 open questions list the empty slots; typing an answer fills one", async () => {
  await surgeon("seeded-note-b", true);
  const open = agent().locator("[data-open-question]");
  assert.ok(await open.count() >= 3);
  assert.equal(await agent().locator("[data-open-question=tourniquet]").innerText(), "Tourniquet time?");
  await page.locator("#note-pause").fill("Tourniquet up for 85 minutes at 300 mmHg.");
  await page.getByRole("button", { name: "Commit pause" }).click();
  await page.waitForSelector("[data-note-slot=tourniquet]");
  assert.equal(await agent().locator("[data-open-question=tourniquet]").count(), 0);
  assert.match(await agent().locator("[data-note-slot=tourniquet]").innerText(), /85 minutes/);
  assert.equal(await agent().locator("[data-note-slot=tourniquet] [data-source-mark]").count(), 0, "a typed sentence cites no transcript line: no mark");
  // a correction on a slot that holds record sentences is added beside them
  const before = await agent().locator("[data-note-slot=drain] [data-note-line]").count();
  await page.locator("#note-pause").fill("A suction drain was left in the right knee.");
  await page.getByRole("button", { name: "Commit pause" }).click();
  await page.waitForTimeout(700);
  assert.equal(await agent().locator("[data-note-slot=drain] [data-note-line]").count(), before + 1);
});
await check("N5 a session is kept per case: reload keeps the typed answer and the pick", async () => {
  await surgeon("seeded-note-b");
  assert.equal(await agent().locator("[data-note-slot=tourniquet]").count(), 1, "answer survives a reload of the case");
});
await check("N6 a seed with no sheet and a sheet with a broken seed load without error", async () => {
  await surgeon("seed-no-sheet");
  assert.equal(await page.locator("[data-note-agent]").count(), 0, "no sheet, no agent block");
  assert.ok(!REMOVED.test(await page.locator("body").innerText()));
  await surgeon("seed-broken");
  assert.equal(await agent().count(), 1);
  assert.equal(await agent().locator("[data-note-line]").count(), 0);
  assert.ok(await agent().locator("[data-open-question]").count() >= 10, "every slot is an open question");
  assert.ok(!/not yet stated/i.test(await agent().innerText()));
});
await check("N7 a pack with neither seed nor sheet renders no agent block and no sentence about one", async () => {
  for (const id of ["plain", "track-a"]) {
    await surgeon(id);
    assert.equal(await page.locator("[data-note-agent]").count(), 0, id);
    const body = await page.locator("body").innerText();
    assert.ok(!/OT note agent|beat sheet|data-note-agent/i.test(body), id);
  }
});
// (before N8, which signs the lap note: a signed note is closed for the case)
const npOpen = async (id, fresh = true) => { await surgeon(id, fresh); await agent().waitFor(); };
await check("N7 lap chole keeps its gap box as on 143dfd4: the label reads One gap and the counter reads n/3; other sheets read Question with no counter", async () => {
  const lapUrl = `${url}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(lapUrl, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Surgeon", exact: true }).click();
  await page.waitForTimeout(1200);
  await page.locator("#note-pause").fill("Dense adhesions to an inflamed gallbladder with a frozen Calot.");
  await page.getByRole("button", { name: "Commit pause" }).click();
  await agent().locator("[data-question]").waitFor({ timeout: 8000 });
  const box = await agent().locator("[data-question]").evaluate((el) => el.parentElement.parentElement.innerText);
  assert.match(box, /one gap/i);
  assert.match(box, /\b[1-3]\/3\b/);
  await npOpen(NPC.keyed, true);
  await page.getByRole("button", { name: /Talk operative note/ }).click();
  await agent().locator("[data-question]").waitFor();
  const slotBox = await agent().locator("[data-question]").evaluate((el) => el.parentElement.parentElement.innerText);
  assert.ok(/question/i.test(slotBox) && !/one gap|\d\/3/i.test(slotBox), slotBox);
});
await check("N8 lap chole still works: same sections and controls, typed sentence lands in the draft, no removed labels, no draft badge", async () => {
  await mock("sim-lap-chole", noFilm);
  await surgeon("sim-lap-chole");
  const text = await agent().innerText();
  assert.ok(!REMOVED.test(text) && !/\bdraft\b/i.test(text), text.match(REMOVED)?.[0]);
  assert.ok(text.includes("Case 370124 · 73M") && text.includes("Talk operative note") && text.includes("Entry + ports"));
  assert.equal(await agent().locator("[data-reconcile], [data-open-question]").count(), 0);
  await page.locator("#note-pause").fill("Dense adhesions to an inflamed gallbladder.");
  await page.getByRole("button", { name: "Commit pause" }).click();
  await page.waitForTimeout(800);
  const draft = await agent().innerText();
  assert.ok(draft.includes("Dense adhesions to an inflamed gallbladder."), "typed sentence in the draft");
  assert.ok(Number(draft.match(/(\d+)\/18 beats heard/)?.[1]) >= 1, draft.match(/\d+\/18 beats heard/)?.[0]);
  await agent().getByRole("button", { name: /^Sign$/ }).click();
  await page.waitForTimeout(600);
  assert.equal(await agent().getByText("signed", { exact: true }).count(), 1);
  await unmock("sim-lap-chole");
});
const seededState = async (id) => {
  const body = await (await fetch(`${url}/api/cases/${id}`)).json();
  return { declared: Boolean(body.manifest?.note_agent), seeded: (body.noteSeed?.items?.length ?? 0) > 0 };
};
const tkrState = haveTkr ? await seededState(TKR) : null;
const openState = haveOpen ? await seededState(OPEN) : null;
const SEEDED_ONLY = {
  tkr: ["N9 TKR Surgeon opens with a filled note", "N10 TKR typing an answer for Tourniquet fills it"],
  open: ["N11 HyLED Surgeon shows Film sentences, which seek"],
};
for (const [key, state] of [["tkr", tkrState], ["open", openState]]) {
  for (const name of SEEDED_ONLY[key]) {
    if (!state) skip(name, "pack is not on this machine");
    else if (!state.declared) skip(name, "pack declares no note_agent");
    else if (!state.seeded) skip(name, "pack declares note_agent but has no note seed", true);
  }
}
if (tkrState?.declared && tkrState.seeded) {
  await check("N9 TKR Surgeon opens with a filled note: more than 8 sentences, none says Not yet stated, the recorded blood loss with no reconcile row (an expectation is not a said value), Sign open", async () => {
    await surgeon(TKR);
    const lines = await agent().locator("[data-note-line]").count();
    assert.ok(lines > 8, `${lines} sentences`);
    assert.ok(!/not yet stated/i.test(await agent().innerText()));
    assert.ok(!REMOVED.test(await agent().innerText()));
    assert.equal(await agent().locator("[data-note-slot=blood_loss] [data-reconcile]").count(), 0, "no reconcile on an expectation");
    assert.ok(await agent().getByRole("button", { name: /^Sign$/ }).isEnabled(), "Sign is never blocked by the expectation");
    // (Signing is checked on the packs made for it: a note is kept once per case, and the real packs' notes are shared by later checks.)
  });
  await check("R4-UI1 F2/F7 TKR note: blood-loss slot shows the recorded value and a plain Heard expectation; no sign-out; Complications has no 'no complications expected'", async () => {
    await surgeon(TKR, true);
    const loss = flat(await agent().locator("[data-note-slot=blood_loss]").innerText());
    assert.ok(/500 mL/.test(loss), loss);
    assert.ok(/Expected blood loss of 250 to 300 mL per knee was stated at the briefing\./.test(loss), loss);
    assert.ok(!/sign-out/i.test(await agent().innerText()), "sign-out wording");
    const comp = flat(await agent().locator("[data-note-slot=complications]").innerText());
    assert.ok(!/no expected|unexpected complications/i.test(comp), comp);
    assert.ok(/ephedrine/i.test(comp), comp);
  });
  await check("N10 TKR: typing an answer for Tourniquet fills it; a Heard sentence moves the clock", async () => {
    await surgeon(TKR, true);
    assert.equal(await agent().locator("[data-open-question=tourniquet]").count(), 1);
    await page.locator("#note-pause").fill("Tourniquet inflated at 300 mmHg for 70 minutes.");
    await page.getByRole("button", { name: "Commit pause" }).click();
    await page.waitForSelector("[data-note-slot=tourniquet]");
    const line = agent().locator("[data-note-line][data-source=heard][data-seek]").first();
    const t = Number(await line.getAttribute("data-seek"));
    await line.click();
    await page.waitForTimeout(250);
    assert.equal(await caseTime(), Math.round(t / 1000) * 1000, "slider steps are 1 s");
  });
}
if (openState?.declared && openState.seeded) {
  await check("N11 HyLED Surgeon shows Film sentences, which seek", async () => {
    // A staged copy may carry media/ as a symlink out of the pack, which the media route refuses on purpose; serve a stand-in.
    await page.route(`**/api/cases/${OPEN}/media/**`, (route) => route.fulfill({ status: 200, contentType: "video/mp4", body: readFileSync(tiny) }));
    await surgeon(OPEN);
    const film = agent().locator("[data-note-line][data-source=film]");
    assert.ok(await film.count() >= 5);
    assert.ok(!/not yet stated/i.test(await agent().innerText()));
    const t = Number(await film.first().getAttribute("data-seek"));
    await film.nth(2).click();
    await page.waitForTimeout(250);
    assert.ok((await caseTime()) > 0 || t === 0);
    assert.ok(await agent().locator("[data-open-question]").count() >= 3);
  });
}

await check("5 interim milestones.json (object shape) loads: no milestones, no error, no room-clock time", async () => {
  const api = await fetch(`${url}/api/cases/interim-milestones`);
  assert.equal(api.status, 200);
  assert.deepEqual((await api.json()).milestones, []);
  await load("interim-milestones");
  await page.getByRole("button", { name: "Surgeon", exact: true }).click();
  await page.waitForTimeout(400);
  assert.equal(await page.locator("[data-lane=PROCESS] button").count(), 0);
  assert.ok(!/Patient on the table|Table empty/.test(await page.locator("main").innerText()));
});

// ---- demo-ui-fix3
const post = (path, body, raw = false) => fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: raw ? body : JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
const noteGet = (caseId, sessionId) => fetch(`${url}/api/note-agent?caseId=${caseId}&sessionId=${sessionId}`).then((r) => r.json());
await check("R3-3 note-agent route: malformed JSON, empty body, null, wrong types give 400; over the limits 413 or 400", async () => {
  for (const [label, body, raw] of [["not json", "{", true], ["empty", "", true], ["null", "null", true], ["array", "[]", true], ["number sessionId", { sessionId: 7, caseId: "seeded-plain", text: "x" }], ["number text", { sessionId: "s", caseId: "seeded-plain", text: 5 }], ["object caseId", { sessionId: "s", caseId: {}, text: "x" }], ["bad action", { sessionId: "s", caseId: "seeded-plain", action: 3 }]]) {
    const got = await post("/api/note-agent", body, raw);
    assert.equal(got.status, 400, `${label}: ${got.status}`);
    assert.ok(typeof got.json?.error === "string" && got.json.error.length < 80, `${label}: short message`);
  }
  const long = await post("/api/note-agent", { sessionId: "s-text", caseId: "seeded-plain", text: "a".repeat(4001) });
  assert.ok([400, 413].includes(long.status), `4001 chars: ${long.status}`);
  const edge = await post("/api/note-agent", { sessionId: "s-text", caseId: "seeded-plain", text: "a".repeat(4000) });
  assert.equal(edge.status, 200, `4000 chars: ${edge.status}`);
  const id = await post("/api/note-agent", { sessionId: "i".repeat(101), caseId: "seeded-plain", text: "x" });
  assert.ok([400, 413].includes(id.status), `101-char sessionId: ${id.status}`);
  assert.equal((await post("/api/note-agent", { sessionId: "i".repeat(100), caseId: "seeded-plain", text: "x" })).status, 200);
  let last = 200;
  for (let n = 0; n < 201 && last === 200; n += 1) last = (await post("/api/note-agent", { sessionId: "s-many", caseId: "seeded-many", text: `line ${n}` })).status;
  assert.ok([400, 413].includes(last), `201st commit: ${last}`);
});
await check("R3-3 assistant route: malformed JSON, empty body, null, wrong types give 400; over the limit 413 or 400", async () => {
  const ok = { question: "Any alarms?", fallback: { answer: "x", citations: [] } };
  assert.equal((await post("/api/assistant", ok)).status, 200);
  for (const [label, body, raw] of [["not json", "{", true], ["empty", "", true], ["null", "null", true], ["array", "[]", true], ["number question", { ...ok, question: 5 }], ["no fallback", { question: "q" }], ["null fallback", { question: "q", fallback: null }], ["number answer", { question: "q", fallback: { answer: 3, citations: [] } }], ["citations not a list", { question: "q", fallback: { answer: "x", citations: {} } }]]) {
    const got = await post("/api/assistant", body, raw);
    assert.equal(got.status, 400, `${label}: ${got.status}`);
  }
  assert.ok([400, 413].includes((await post("/api/assistant", { ...ok, question: "q".repeat(4001) })).status));
});
await check("R3-4 a signed note is closed: commit and pick return 409 and change nothing", async () => {
  const sessionId = "signed-1";
  assert.equal((await post("/api/note-agent", { sessionId, caseId: "seeded-plain", text: "Tourniquet 300 mmHg." })).status, 200);
  assert.equal((await post("/api/note-agent", { sessionId, caseId: "seeded-plain", action: "sign" })).status, 200);
  const before = JSON.stringify((await noteGet("seeded-plain", sessionId)).state);
  assert.equal(JSON.parse(before).signed, true);
  const commit = await post("/api/note-agent", { sessionId, caseId: "seeded-plain", text: "Another sentence after signing." });
  assert.equal(commit.status, 409, `commit on signed: ${commit.status}`);
  assert.equal((await post("/api/note-agent", { sessionId, caseId: "seeded-plain", action: "pick", slot: "blood_loss", index: 0 })).status, 409);
  assert.equal(JSON.stringify((await noteGet("seeded-plain", sessionId)).state), before, "state unchanged");
  assert.equal((await post("/api/note-agent", { sessionId, caseId: "seeded-plain", action: "sign" })).status, 200);
  assert.equal(JSON.stringify((await noteGet("seeded-plain", sessionId)).state), before, "signing twice changes nothing");
});
await check("R3-9 sessions are keyed by sessionId plus case: the same id in another case leaves the first note alone", async () => {
  const sessionId = "shared-id";
  assert.equal((await post("/api/note-agent", { sessionId, caseId: "seeded-plain-b", text: "Tourniquet inflated at 300 mmHg for 70 minutes." })).status, 200);
  const before = JSON.stringify((await noteGet("seeded-plain-b", sessionId)).state);
  assert.ok(before.includes("Tourniquet inflated"));
  assert.equal((await post("/api/note-agent", { sessionId, caseId: "seeded-plain-c", text: "Tourniquet inflated at 250 mmHg." })).status, 200);
  assert.equal(JSON.stringify((await noteGet("seeded-plain-b", sessionId)).state), before, "first case's note is unchanged");
  assert.ok(JSON.stringify((await noteGet("seeded-plain-c", sessionId)).state).includes("250 mmHg"));
});
await check("R3-5 milestones are drawn once: a process event of the same kind within 60 s is not drawn or listed again", async () => {
  await mock(FIX, (j) => {
    const mark = j.milestones[0];
    j.events.push({ id: "ev-dup-on", kind: "process", label: "Patient on the table", note: "Seen at the table.", t_start: mark.t_rel_ms + 20000, t_end: mark.t_rel_ms + 20000 });
    j.role = { ...(j.role ?? {}), room_record: [...(j.role?.room_record ?? []), { event_id: "ev-dup-on", text: "Patient on the table (camera)." }] };
  });
  await load(FIX);
  const total = (await (await fetch(`${url}/api/cases/${FIX}`)).json()).milestones.length;
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator("[data-lane=PROCESS] button").count(), total, "PROCESS marks = milestones");
  await page.getByRole("button", { name: "Surgeon", exact: true }).click();
  await page.waitForTimeout(300);
  const text = flat(await page.locator("main").innerText());
  assert.ok(!text.includes("(camera)"), "the echoing room record row is not listed");
  assert.equal((text.match(/Patient on the table/g) ?? []).length, 1, "listed once");
  await unmock(FIX);
});
await check("R3-13 note header reads OT note: no 'agent', no 'live collector'", async () => {
  await load("sim-lap-chole");
  await page.getByRole("button", { name: "Surgeon", exact: true }).click();
  await page.waitForTimeout(400);
  const header = flat(await agent().first().textContent());
  assert.ok(header.includes("OT note"), "header");
  assert.ok(!/OT Note Agent|live collector/i.test(header), header.match(/OT Note Agent|live collector/i)?.[0]);
});

// ---- demo-ui-rr: respiratory rate tiles, trace, Night chat
const rrMock = (j, { etco2 = true, rr = true } = {}) => {
  noFilm(j);
  const rows = [];
  for (let t = 0; t <= 20 * 60000; t += 10000) rows.push({ t, hr: 70, sys: null, dia: null, spo2: 98, etco2: etco2 ? 35 : null, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: rr ? (t < 600000 ? 14 : 18) : null });
  j.physio = rows;
};
const tileLabels = async () => (await player().locator("[data-vitals-tiles] > div").allInnerTexts()).map((t) => t.split("\n")[0].trim());
await check("RR-UI1 tiles: RR beside HR, NIBP/ABP, SpO2, EtCO2 when the pack has rr; trace row present", async () => {
  await mock("sim-lap-chole", (j) => rrMock(j));
  await load();
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.locator('input[aria-label="Case time"]').first().fill(String(15 * 60000));
  await page.waitForTimeout(200);
  const tiles = flat(await player().locator("[data-vitals-tiles]").innerText());
  assert.match(tiles, /HR 70 .*SpO₂ 98% EtCO₂ 35 RR 18/, tiles);
  assert.equal(await player().locator('[data-trace="rr"]').count(), 1, "RR trace");
  await unmock("sim-lap-chole");
});
await check("RR-UI2 no rr values: no RR tile, no RR trace; no etco2 values: no EtCO2 tile", async () => {
  await mock("sim-lap-chole", (j) => rrMock(j, { rr: false }));
  await load();
  assert.ok((await tileLabels()).includes("EtCO₂"), "EtCO2 tile with values");
  assert.ok(!(await tileLabels()).includes("RR"), "no RR tile");
  assert.equal(await player().locator('[data-trace="rr"]').count(), 0, "no RR trace");
  await unmock("sim-lap-chole");
  await mock("sim-lap-chole", (j) => rrMock(j, { etco2: false }));
  await load();
  const labels = await tileLabels();
  assert.ok(!labels.includes("EtCO₂") && labels.includes("RR"), labels.join(","));
  assert.equal(await player().locator('[data-trace="etco2"]').count(), 0);
  await unmock("sim-lap-chole");
});
await check("RR-UI3 RR trace scales to its data with minimum span 8", async () => {
  await mock("sim-lap-chole", (j) => rrMock(j));
  await load();
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.locator('input[aria-label="Case time"]').first().fill(String(10 * 60000));
  await page.waitForTimeout(200);
  const d = await player().locator('[data-trace="rr"]').getAttribute("d");
  const ys = [...d.matchAll(/[ML]([\d.]+),(-?[\d.]+)/g)].map((m) => Number(m[2]));
  // rr 14 and 18 in a 5-row band: span 4 is widened to 8, so the two levels differ by half the band height, not all of it
  const spread = Math.max(...ys) - Math.min(...ys);
  const band = (132 - 18) / 5 - 4;
  assert.ok(spread > 0.3 * band && spread < 0.7 * band, `spread ${spread} of band ${band}`);
  await unmock("sim-lap-chole");
});
await check("RR-UI4 five tiles fit at 1440 and 390 with no sideways scroll", async () => {
  await mock("sim-lap-chole", (j) => rrMock(j));
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const ctx = await browser.newContext({ viewport: size });
    const p = await ctx.newPage();
    await p.route("**/api/cases/sim-lap-chole", async (route) => { const json = await (await route.fetch()).json(); rrMock(json); await route.fulfill({ json }); });
    await p.goto(url, { waitUntil: "networkidle" });
    await p.waitForTimeout(500);
    const got = await p.evaluate(() => {
      const box = document.querySelector("[data-vitals-tiles]");
      const kids = [...box.children].map((c) => c.getBoundingClientRect());
      return { n: kids.length, right: Math.max(...kids.map((k) => k.right)), left: Math.min(...kids.map((k) => k.left)), tops: new Set(kids.map((k) => Math.round(k.top))).size, scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth, boxScroll: box.scrollWidth - box.clientWidth };
    });
    assert.equal(got.n, 5, `${size.width}: tiles`);
    assert.ok(got.left >= -0.5 && got.right <= size.width + 0.5, `${size.width}: tiles inside the screen`);
    assert.ok(got.scroll <= 0 && got.boxScroll <= 0, `${size.width}: sideways scroll ${got.scroll}/${got.boxScroll}`);
    assert.ok(size.width >= 1000 ? got.tops === 1 : got.tops <= 2, `${size.width}: rows ${got.tops}`);
    await ctx.close();
  }
  await unmock("sim-lap-chole");
});
await check("RR-UI5 Night chat answers respiratory rate and ventilation changes from the rows, or Not in this record.", async () => {
  const ask = async (q) => {
    await page.getByPlaceholder("Ask the case record…").fill(q);
    await page.getByRole("button", { name: "Ask case record" }).click();
    await page.waitForTimeout(200);
    return flat(await page.locator("section:has-text('Night queries')").first().innerText());
  };
  await mock("sim-lap-chole", (j) => rrMock(j));
  await load();
  await page.getByRole("button", { name: "Night", exact: true }).click();
  const a = await ask("What was the respiratory rate?");
  const lapZero = (await (await fetch(`${url}/api/cases/sim-lap-chole`)).json()).manifest.clock.t0;
  const zone = /([+-])(\d\d):(\d\d)$/.exec(lapZero);
  const hhmmAt = (ms) => { const d = new Date(Date.parse(lapZero) + ms + (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000); return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
  assert.ok(a.includes("14 to 18 per minute") && a.includes(`14 to 18 at ${hhmmAt(600000)}`) && !/T\+/.test(a), a.slice(0, 300));
  assert.ok((await ask("Any ventilation changes?")).includes(`14 to 18 at ${hhmmAt(600000)}`));
  await unmock("sim-lap-chole");
  await mock("sim-lap-chole", (j) => rrMock(j, { rr: false }));
  await load();
  await page.getByRole("button", { name: "Night", exact: true }).click();
  for (const q of ["What was the respiratory rate?", "Any ventilation changes?"]) assert.ok((await ask(q)).includes("Not in this record."), q);
  await unmock("sim-lap-chole");
});
if (haveTkr) await check("RR-UI6 TKR: no EtCO2 tile (pack has none), RR tile and RR trace shown", async () => {
  await load(TKR);
  const labels = await tileLabels();
  assert.ok(!labels.includes("EtCO₂"), labels.join(","));
  const hasRr = (await (await fetch(`${url}/api/cases/${TKR}`)).json()).physio.some((r) => r.rr !== null);
  if (hasRr) { assert.ok(labels.includes("RR"), labels.join(",")); assert.equal(await player().locator('[data-trace="rr"]').count(), 1); }
});


// ---- demo-noteprop addendum 5: no status phrase for a fact the pack does not hold; the clock total is the patient window
await check("R5-UI1 N36 every recorded pack, every role: no 'Not in this pack' / 'None in pack' / 'NONE IN THIS PACK' / 'Nothing in the record' / 'No source spans' on screen, and the player's total is the patient window (on the table to table empty) when the pack has both marks", async () => {
  for (const real of realPacks) {
    const api = await (await fetch(`${url}/api/cases/${real.id}`)).json();
    const on = api.milestones.find((item) => item.kind === "patient_on_table");
    const off = [...api.milestones].reverse().find((item) => item.kind === "table_empty");
    await load(real.id);
    for (const roleName of ["Surgeon", "PACU", "Night"]) {
      await page.getByRole("button", { name: roleName, exact: true }).click();
      await page.waitForTimeout(400);
      const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
      for (const phrase of [/none in pack/i, /nothing in the record/i, /no source spans/i, /no clinical lines in this pack/i, /none in this pack/i]) assert.ok(!phrase.test(text), `${real.id}/${roleName}: ${phrase}`);
      // A pack with monitor rows has no vitals overlay (the strip is another lane's), so the phrase appears nowhere.
      if (api.physio.length) assert.ok(!/not in this pack/i.test(text), `${real.id}/${roleName}: Not in this pack`);
    }
    if (on && off && off.t_rel_ms > on.t_rel_ms) {
      const total = Math.round((off.t_rel_ms - on.t_rel_ms) / 1000);
      const clock = `${String(Math.floor(total / 3600)).padStart(2, "0")}:${String(Math.floor((total % 3600) / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
      const shown = (await player().innerText()).replace(/\s+/g, " ");
      assert.ok(shown.includes(`/ ${clock}`), `${real.id}: the total should read ${clock}: ${shown.slice(0, 200)}`);
    }
  }
});

// ---- demo-ui-fix4
const askNight = async (q) => {
  await page.getByPlaceholder("Ask the case record…").fill(q);
  await page.getByRole("button", { name: "Ask case record" }).click();
  await page.waitForTimeout(250);
  return flat(await page.locator("section:has-text('Night queries')").first().innerText());
};
if (haveTkr) await check("R4-UI2 F3/F4/F5/F9 TKR Night chat: pressure from what_changed, spinal from the block span, start and end from milestones, no item codes, sentence-case chip, gap wording", async () => {
  await load(TKR);
  await page.getByRole("button", { name: "Night", exact: true }).click();
  let a = await askNight("What happened to the blood pressure after the spinal?");
  assert.ok(/06:47/.test(a) && /06:55/.test(a) && /ephedrine/i.test(a) && !/next cycle/i.test(a), a.slice(0, 400));
  a = await askNight("When was the spinal given?");
  assert.ok(/06:19/.test(a) && /06:35/.test(a) && !/07:10|proceeded/.test(a), a.slice(0, 400));
  a = await askNight("What time did the operation start?");
  assert.ok(/06:08/.test(a) && /patient on the table/i.test(a) && !/Not in this record\./.test(a), a.slice(0, 400));
  a = await askNight("When did surgery end?");
  assert.ok(/11:25/.test(a) && /table empty/i.test(a), a.slice(0, 400));
  assert.ok(/Not in this record\./.test(await askNight("What was the tourniquet time?")));
  a = await askNight("Was the Time Out completed?");
  assert.ok(!/\bT[1-7]\b/.test(a) && (/5 of 7 items heard/.test(a) || /Heard\b.*Not heard\b/.test(a)), a.slice(0, 400));
  const chips = await page.locator("section:has-text('Night queries') button").allInnerTexts();
  assert.ok(chips.every((t) => !/\b[A-Z]{4,}\b/.test(t.replace(/\b(?:NIBP|PACU|PICO|Ask|OT)\b/g, ""))), chips.join("|"));
  a = await askNight("Any capture gaps?");
  assert.ok(!/gap\(s\)/.test(a) && /\b1 (?:[a-z]+ ){0,2}gap\b/.test(a), a.slice(0, 300));
});
if (haveTkr) await check("R4-UI3 F3 TKR: no checklist item code T1..T7 and no all-caps event label on any role view at 1440 and 390", async () => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await load(TKR);
    for (const role of ["Surgeon", "PACU", "Night"]) {
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForTimeout(200);
      const texts = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll("[title],[aria-label]")].map((n) => `${n.getAttribute("title") ?? ""} ${n.getAttribute("aria-label") ?? ""}`)].join("\n"));
      assert.ok(!/\bT[1-7]\b/.test(texts), `${width}/${role}: ${texts.match(/.{20}\bT[1-7]\b.{20}/)?.[0]}`);
      assert.ok(!/Time Out INCOMPLETE/.test(texts), `${width}/${role}: all-caps label`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
});
await check("R4-UI4 F8 lap film cards: absent film shows the card with no status word and no button; present film shows no 'film ready'; lap note has no 'Not yet stated', and a PAC the pack does not hold is not drawn", async () => {
  await mock("sim-lap-chole", noFilm);
  await load();
  await page.getByRole("button", { name: "Night", exact: true }).click();
  await page.waitForTimeout(200);
  const absent = page.locator('[data-film-card="absent"]');
  assert.ok(await absent.count() >= 1, "absent film cards");
  assert.equal(await absent.locator("button:not(:has-text('Pin'))").count(), 0, "no play affordance on an absent clip");
  for (const role of ["Surgeon", "PACU", "Night"]) {
    await page.getByRole("button", { name: role, exact: true }).click();
    await page.waitForTimeout(200);
    const body = await page.locator("body").innerText();
    assert.ok(!/film not in drop|film ready|not yet stated|PAC · not in this pack/i.test(body), `${role}: ${body.match(/film not in drop|film ready|not yet stated|PAC · not in this pack/i)?.[0]}`);
  }
  await page.getByRole("button", { name: "PACU", exact: true }).click();
  assert.ok(!/Not in this pack/i.test(await page.locator("body").innerText()), "a PAC the pack does not hold is not drawn");
  await unmock("sim-lap-chole");
  await mock("sim-lap-chole", withFilm);
  await load();
  await page.waitForSelector("video");
  await page.getByRole("button", { name: "Night", exact: true }).click();
  assert.equal(await page.locator('[data-film-card="absent"]').count(), 0);
  assert.ok(!/film ready|film not in drop/i.test(await page.locator("body").innerText()));
  await unmock("sim-lap-chole");
});
if (haveOpen) await check("R4-UI5 F8 open pack: no 'FILM READY' on any card", async () => {
  await page.route(`**/api/cases/${OPEN}/media/**`, (route) => route.fulfill({ status: 200, contentType: "video/mp4", body: readFileSync(tiny) }));
  await load(OPEN);
  for (const role of ["Surgeon", "PACU", "Night"]) {
    await page.getByRole("button", { name: role, exact: true }).click();
    await page.waitForTimeout(200);
    assert.ok(!/film ready/i.test(await page.locator("body").innerText()), role);
  }
});


// ---- demo-ui-vent: contract 1.3 packs (ventilator, device rows), found by what they hold
const apis = {};
for (const item of realPacks) apis[item.id] = await (await fetch(`${url}/api/cases/${item.id}`)).json();
const isVent = (api) => api.physio.some((row) => row.vent_state !== null || row.ppeak !== null);
const VENT_IDS = realPacks.map((item) => item.id).filter((id) => isVent(apis[id]));
const PLAIN_IDS = ["sim-lap-chole", "track-a", ...realPacks.map((item) => item.id).filter((id) => !isVent(apis[id]))];
const setTime = async (ms, pg = page) => { await pg.locator('input[aria-label="Case time"]').first().fill(String(ms)); await pg.waitForTimeout(250); };
const valueOf = async (label, pg = page) => (await pg.locator(`[data-player] [data-tile="${label}"] p`).nth(1).innerText().catch(() => null));
const rowWith = (api, pred) => api.physio.find(pred);
await check("VU0 at least one pack holds ventilator values and one does not (checks below need both)", async () => {
  assert.ok(VENT_IDS.length >= 1, "no pack with ventilator values");
  assert.ok(PLAIN_IDS.length >= 1);
});
await check("VU1 ventilator panel: shown only when the pack has ventilator values; tiles at the cursor equal the row; Standby shows the state and dashes", async () => {
  for (const id of PLAIN_IDS) { await load(id); assert.equal(await page.locator("[data-vent-panel]").count(), 0, `${id}: no panel without ventilator values`); }
  for (const id of VENT_IDS) {
    const api = apis[id];
    await load(id);
    assert.equal(await page.locator("[data-vent-panel]").count(), 1, `${id}: panel`);
    const row = rowWith(api, (r) => r.vent_mode && [r.ppeak, r.pplat, r.peep, r.vt_exp, r.mv, r.fio2, r.vent_rate, r.compl].every((v) => v !== null) && r.t % 1000 === 0);
    assert.ok(row, `${id}: a full ventilator row`);
    await setTime(row.t);
    assert.equal((await valueOf("Mode")).trim(), row.vent_mode, `${id}: mode`);
    for (const [label, key] of [["Ppeak", "ppeak"], ["Pplat", "pplat"], ["PEEP", "peep"], ["Vt exp", "vt_exp"], ["MV", "mv"], ["FiO₂", "fio2"], ["Rate", "vent_rate"], ["Compl", "compl"]]) assert.equal((await valueOf(label)).trim(), String(row[key]), `${id}: ${label}`);
    const standby = rowWith(api, (r) => r.vent_state === "Standby" && r.ppeak === null);
    await setTime(standby.t);
    assert.equal((await valueOf("Mode")).trim(), "Standby", `${id}: standby mode`);
    assert.equal((await valueOf("Ppeak")).trim(), "—", `${id}: no value in Standby`);
    const labels = (await page.locator("[data-vent-tiles] > div").allInnerTexts()).map((t) => t.split("\n")[0].trim());
    assert.ok(labels[0].startsWith("Vent mode") && labels.length >= 6, labels.join("|"));
  }
});
await check("VU2 mode band: labelled segments in order (Standby, each mode, Standby), each seeks to its start; matches the pack's own mode events", async () => {
  for (const id of VENT_IDS) {
    const api = apis[id];
    await load(id);
    const segs = await page.locator("[data-mode-segment]").evaluateAll((els) => els.map((el) => [el.getAttribute("data-mode-segment"), el.innerText.trim(), el.getAttribute("title"), Math.round(parseFloat(el.style.left) * 1000) / 1000]));
    const modes = segs.map((seg) => seg[0]);
    const events = api.events.filter((e) => /^Ventilator mode/i.test(e.label)).map((e) => e.label.replace(/^Ventilator mode:\s*/i, "").replace(/\.$/, ""));
    assert.deepEqual(modes.filter((m) => m !== "Standby").map((m) => m.toLowerCase()), events.map((m) => m.toLowerCase()), `${id}: ${modes.join(">")} vs ${events.join(">")}`);
    assert.equal(modes[0], "Standby", `${id}: starts on Standby`);
    assert.ok(segs.every((seg) => seg[1] === seg[0]), `${id}: each segment is labelled`);
    const lefts = segs.map((seg) => seg[3]);
    assert.deepEqual(lefts, [...lefts].sort((a, b) => a - b));
    const target = page.locator("[data-mode-segment]").nth(1);
    await target.evaluate((el) => el.click());
    await page.waitForTimeout(200);
    const first = api.events.find((e) => /^Ventilator mode/i.test(e.label));
    assert.ok(Math.abs((await seekTime()) - first.t_start) <= 11000, `${id}: seek ${await seekTime()} vs ${first.t_start}`);
  }
});
await check("VU3 traces: airway pressure (Ppeak with Pplat), tidal volume, FiCO2 on the EtCO2 row; no line through Standby", async () => {
  for (const id of VENT_IDS) {
    const api = apis[id];
    await load(id);
    const run = rowWith(api, (r) => r.vent_mode === "VCV" && r.ppeak !== null);
    await setTime(run.t);
    for (const name of ["ppeak", "pplat", "vt"]) assert.ok(((await page.locator(`[data-player] [data-trace="${name}"]`).getAttribute("d")) ?? "").length > 10, `${id}: ${name} path`);
    if (api.physio.some((r) => r.fico2 !== null)) assert.equal(await page.locator('[data-player] [data-trace="fico2"]').count(), 1, `${id}: FiCO2 line`);
    assert.equal(await page.locator('[data-player] [data-trace="etco2"]').count(), 1);
    await setTime(0);
    // The window is 0 to 180 s (600 s on a pack without film and with slow samples: read it from the label); ventilator frames begin late in it, so nothing is drawn before them (no line through Standby).
    const windowMs = Number((await player().innerText()).match(/(\d+)s window/)?.[1] ?? 180) * 1000;
    const firstFrame = api.physio.find((r) => r.ppeak !== null).t;
    for (const name of ["ppeak", "vt"]) {
      const xs = [...(((await page.locator(`[data-player] [data-trace="${name}"]`).getAttribute("d")) ?? "").matchAll(/[ML]([\d.]+),/g))].map((m) => Number(m[1]));
      assert.ok(xs.every((x) => x >= (firstFrame / windowMs) * 900 - 1), `${id}: ${name} starts at the first frame, not before (${xs[0]})`);
    }
  }
});
await check("VU4 monitor: Pulse beside HR only when they differ by more than 5 in the current row; PI tile when the pack has pi", async () => {
  let differKinds = 0;
  for (const id of VENT_IDS) {
    const api = apis[id];
    await load(id);
    const differ = rowWith(api, (r) => r.hr !== null && r.pulse !== null && Math.abs(r.hr - r.pulse) > 5 && r.t % 1000 === 0);
    const same = rowWith(api, (r) => r.hr !== null && r.pulse !== null && Math.abs(r.hr - r.pulse) <= 5 && r.t % 1000 === 0);
    assert.ok(differ || same, `${id}: rows with hr and pulse`);
    if (differ) {
      differKinds += 1;
      await setTime(differ.t);
      assert.equal((await valueOf("Pulse"))?.trim(), String(differ.pulse), `${id}: Pulse tile`);
      const tiles = (await page.locator("[data-vitals-tiles] > div").allInnerTexts()).map((t) => t.split("\n")[0].trim());
      assert.equal(tiles[tiles.indexOf("HR") + 1], "Pulse", "beside HR");
    }
    if (same) { await setTime(same.t); assert.equal(await page.locator('[data-player] [data-tile="Pulse"]').count(), 0, `${id}: no Pulse tile when they agree`); }
    if (api.physio.some((r) => r.pi !== null)) { const pi = rowWith(api, (r) => r.pi !== null && r.t % 1000 === 0); await setTime(pi.t); assert.equal((await valueOf("PI"))?.trim(), String(pi.pi)); }
    assert.equal(await page.locator('[data-player] [data-tile="N₂O"]').count(), api.physio.some((r) => r.n2o_et !== null) ? 1 : 0, `${id}: N2O tile only when present`);
  }
  assert.ok(differKinds >= 1, "a pack whose pulse differs from HR");
  for (const id of PLAIN_IDS) { await load(id); assert.equal(await page.locator('[data-player] [data-tile="Pulse"], [data-player] [data-tile="PI"]').count(), 0, `${id}: no pulse or PI without the columns`); }
});
const overlaps = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
await check("VU5 alarms: one ALARMS lane; marks coloured by priority; overlapping marks are count chips that open a list (time, label, duration, priority); each row seeks; no bare code shown", async () => {
  for (const size of [{ width: 1440, height: 900, role: "PACU" }, { width: 390, height: 844, role: "Night" }]) {
    const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height } });
    const p = await ctx.newPage();
    for (const id of VENT_IDS) {
      const api = apis[id];
      if (api.alarms.length < 10) continue;
      await p.goto(url, { waitUntil: "networkidle" });
      await p.selectOption("#case-select", id);
      await p.waitForTimeout(700);
      await p.getByRole("button", { name: size.role, exact: true }).click();
      await p.waitForTimeout(300);
      assert.equal(await p.locator("[data-lane=ALARMS]").count(), 1, `${id}: one ALARMS lane`);
      const lane = p.locator("[data-lane=ALARMS]");
      const singles = await lane.locator("[data-alarm-mark]").count();
      const chips = await lane.locator("[data-alarm-cluster]").evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-alarm-cluster"))));
      assert.equal(singles + chips.reduce((a, b) => a + b, 0), api.alarms.length, `${id}/${size.width}: every alarm is a mark or in a chip`);
      assert.ok(chips.length >= 1, `${id}: chips exist`);
      assert.ok(singles + chips.length < api.alarms.length, `${id}: fewer things drawn than alarms`);
      const boxes = await lane.locator("button").evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, text: el.getAttribute("aria-label") }; }));
      for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) assert.ok(!overlaps(boxes[i], boxes[j]), `${id}/${size.width}: ${boxes[i].text} overlaps ${boxes[j].text}`);
      for (const box of boxes) assert.ok(box.left >= -1 && box.right <= size.width + 1, `${id}/${size.width}: mark inside the screen`);
      // colour by priority
      const colours = await lane.locator("button").evaluateAll((els) => els.map((el) => [el.getAttribute("title") ?? "", el.className]));
      for (const [title, cls] of colours) {
        if (/High priority/.test(title)) assert.ok(/bg-red-500/.test(cls), title);
        if (/Medium priority/.test(title) && !/alarms from/.test(title)) assert.ok(/bg-amber-400/.test(cls), title);
      }
      assert.ok(colours.some(([title]) => /High priority|highest: high/.test(title)) === api.alarms.some((a) => a.priority === "high"), `${id}: a high-priority mark exists exactly when the rows have one`);
      // the list
      const chip = lane.locator("[data-alarm-cluster]").first();
      const count = Number(await chip.getAttribute("data-alarm-cluster"));
      await chip.click();
      await p.waitForTimeout(200);
      const rows = p.locator("[data-alarm-list] [data-alarm-row]");
      assert.equal(await rows.count(), count, `${id}: list rows = chip count`);
      const text = (await rows.first().innerText()).replace(/\s+/g, " ");
      assert.ok(/^\d\d:\d\d:\d\d .+ (\d+ s|\d+ min \d+ s|to the end)/.test(text), `${id}: row text "${text}"`);
      if (size.width >= 640) assert.ok(/(high|medium|low|none)$/i.test(text), `${id}: priority in the row "${text}"`);
      const labelsInList = await rows.evaluateAll((els) => els.map((el) => el.innerText));
      assert.ok(labelsInList.every((t) => !/\(\d{3,}\)|\b\d{5,}\b/.test(t)), `${id}: no bare code in the list`);
      const sideways = await p.evaluate(() => document.documentElement.scrollWidth);
      assert.equal(sideways, size.width, `${id}/${size.width}: no sideways scroll with the list open`);
      const second = rows.nth(Math.min(1, count - 1));
      const wanted = await second.getAttribute("title");
      await second.click();
      await p.waitForTimeout(250);
      const at = Number(await p.locator('input[aria-label="Case time"]').first().inputValue());
      const t = wanted.match(/^(\d\d):(\d\d):(\d\d)/);
      const t0 = api.manifest.clock.t0.match(/T(\d\d):(\d\d):(\d\d)/);
      const secs = ((((Number(t[1]) - Number(t0[1])) * 3600 + (Number(t[2]) - Number(t0[2])) * 60 + Number(t[3]) - Number(t0[3])) + 86400) % 86400) * 1000;
      assert.ok(Math.abs(at - secs) <= 1000, `${id}: row seeks (${at} vs ${secs})`);
      await p.locator("[data-alarm-list] button[aria-label='Close alarm list']").click();
      assert.equal(await p.locator("[data-alarm-list]").count(), 0);
    }
    await ctx.close();
  }
});
await check("VU6 alarm labels that carry a numeric code read 'NIBP … alarm'; the code is in the hover title only", async () => {
  const coded = VENT_IDS.filter((id) => apis[id].alarms.some((a) => a.code));
  if (!coded.length) return skip("VU6", "no pack with coded alarm labels among the packs given");
  for (const id of coded) {
    await load(id);
    const lane = page.locator("[data-lane=ALARMS]");
    const items = await lane.locator("button").evaluateAll((els) => els.map((el) => [el.getAttribute("title"), el.getAttribute("aria-label")]));
    const withCode = items.filter(([title]) => /code \d+/.test(title ?? ""));
    // single marks only: coded alarms that merged into a chip are in the list
    const rows = [];
    for (let i = 0; i < await lane.locator("[data-alarm-cluster]").count(); i += 1) {
      await lane.locator("[data-alarm-cluster]").nth(i).click();
      await page.waitForTimeout(150);
      rows.push(...await page.locator("[data-alarm-list] [data-alarm-row]").evaluateAll((els) => els.map((el) => [el.getAttribute("title"), el.innerText])));
    }
    const all = [...withCode, ...rows.filter(([title]) => /code \d+/.test(title ?? ""))];
    assert.ok(all.length >= 1, `${id}: coded alarms present`);
    for (const [title] of all) assert.ok(/^T\+\S+ · NIBP \w+ alarm · .*code 15\d{4}$/.test(title) || /^T\+\S+ · .+alarm · .*code \d+$/.test(title), title);
    for (const [, shown] of [...items, ...rows]) assert.ok(!/\(\d{3,}\)|\b\d{5,}\b/.test(shown ?? ""), `${id}: shown text "${shown}"`);
  }
});
await check("VU7 DEVICE lane: technical notices and device state changes, dimmer, apart from ALARMS", async () => {
  for (const id of VENT_IDS) {
    const api = apis[id];
    await load(id);
    const device = page.locator("[data-lane=DEVICE]");
    assert.equal(await device.count(), 1, `${id}: DEVICE lane`);
    assert.ok(/opacity-70/.test(await device.getAttribute("class")), "dimmer");
    const titles = await device.locator("button").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
    assert.equal(titles.length, api.inops.length + api.deviceStates.length, `${id}: one mark per notice and state change`);
    for (const state of api.deviceStates) assert.ok(titles.some((t) => t.includes(state.label)), `${id}: ${state.label}`);
    assert.ok(titles.some((t) => /(Monitor|Ventilator) in use/.test(t)), `${id}: ${titles.slice(0, 3)}`);
    assert.ok(titles.some((t) => /lead off|sensor off|no pulse|disconnected/i.test(t)), "a technical notice");
    const alarmLabels = await page.locator("[data-lane=ALARMS] button").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
    assert.ok(alarmLabels.every((t) => !/lead off|sensor off|Monitor in use|Monitor off|Ventilator in use/i.test(t)), `${id}: ALARMS holds alarms only`);
    // the alarm episodes are not drawn a second time as events
    assert.equal(await page.locator("[data-lane='VITALS EVENT']").count(), 0, `${id}: no second alarm lane`);
  }
});
// R13: an SpO2 is a probe off the finger when its pulse differs from the nearest ECG heart rate within 60 s by more than 30 per minute.
const probeRule = (rows) => rows.map((r) => {
  if (r.spo2 === null || r.spo2 === undefined || r.pulse === null || r.pulse === undefined) return r;
  let best = null;
  for (const o of rows) if (o.hr !== null && o.hr !== undefined && Math.abs(o.t - r.t) <= 60000 && (best === null || Math.abs(o.t - r.t) < Math.abs(best.t - r.t))) best = o;
  return best && Math.abs(best.hr - r.pulse) > 30 ? { ...r, spo2: null } : r;
});
await check("VU8 PACU strip: last recorded HR, SpO2, NIBP, EtCO2, RR with their times, and the ventilator mode at the end; not in the other views", async () => {
  for (const id of VENT_IDS) {
    const api = apis[id];
    await load(id);
    await page.getByRole("button", { name: "PACU", exact: true }).click();
    await page.waitForTimeout(250);
    const strip = page.locator("[data-last-recorded]");
    assert.equal(await strip.count(), 1);
    const inb = (v, lo, hi) => v !== null && v !== undefined && v >= lo && v <= hi;
    const on = (api.milestones ?? []).find((m) => m.kind === "patient_on_table"), off = [...(api.milestones ?? [])].reverse().find((m) => m.kind === "table_empty");
    const wEnd = off ? off.t_rel_ms : api.physio[api.physio.length - 1].t;
    const wStart = Math.max(wEnd - 300000, on && on.t_rel_ms < wEnd ? on.t_rel_ms : -Infinity);
    // The pack rule: the last 5 minutes inside the patient window, inside the plausibility bounds, an SpO2 from a bucket with a bad pulse dropped.
    const last = (pred) => [...probeRule(api.physio)].reverse().find((r) => r.t >= wStart && r.t <= wEnd && pred(r));
    const clockOf = (t) => { const d = new Date(Date.parse(api.manifest.clock.t0) + t); const z = (n) => String(n).padStart(2, "0"); const off = 330 * 60000; const l = new Date(d.getTime() + off); return `${z(l.getUTCHours())}:${z(l.getUTCMinutes())}:${z(l.getUTCSeconds())}`; };
    for (const [label, pred, text] of [["HR", (r) => inb(r.hr, 30, 250), (r) => String(r.hr)], ["SpO₂", (r) => inb(r.spo2, 50, 100) && !(r.pulse !== null && !inb(r.pulse, 30, 250)), (r) => `${r.spo2}%`], ["NIBP", (r) => inb(r.nibp_sys, 50, 260) && inb(r.nibp_dia, 20, 160) && r.nibp_dia < r.nibp_sys, (r) => `${r.nibp_sys}/${r.nibp_dia}`], ["EtCO₂", (r) => inb(r.etco2, 10, 100), (r) => String(r.etco2)], ["RR", (r) => inb(r.rr, 4, 60), (r) => String(r.rr)]]) {
      const r = last(pred);
      if (!r) { assert.equal(await strip.locator(`[data-last="${label}"]`).count(), 0, `${id}: ${label} is not shown (nothing valid in the last 5 minutes)`); continue; }
      const got = (await strip.locator(`[data-last="${label}"]`).innerText()).replace(/\s+/g, " ");
      assert.ok(got.includes(text(r)) && got.includes(`at ${clockOf(r.t)}`), `${id}: ${label} "${got}" vs ${text(r)} at ${clockOf(r.t)}`);
    }
    const vent = (await strip.locator('[data-last="Ventilator"]').innerText()).replace(/\s+/g, " ");
    const lastRun = [...api.physio].reverse().find((r) => r.vent_state === "Running" && r.vent_mode);
    const endsStandby = api.physio[api.physio.length - 1].vent_state === "Standby";
    assert.ok(vent.includes(lastRun.vent_mode) && /from \d\d:\d\d:\d\d/.test(vent) && /Standby from \d\d:\d\d:\d\d/.test(vent) === endsStandby, `${id}: "${vent}"`);
    for (const role of ["Surgeon", "Night"]) { await page.getByRole("button", { name: role, exact: true }).click(); await page.waitForTimeout(200); assert.equal(await page.locator("[data-last-recorded]").count(), 0, `${id}: not in ${role}`); }
  }
  if (haveTkr) { await load(TKR); await page.getByRole("button", { name: "PACU", exact: true }).click(); assert.equal(await page.locator('[data-last-recorded] [data-last="Ventilator"]').count(), 0, "TKR has no ventilator line"); }
});
await check("VU9 Night chat from the rows: modes and changes, peak airway pressure, lowest SpO2, alarms by label with counts, the table times", async () => {
  for (const id of VENT_IDS) {
    const api = apis[id];
    await load(id);
    await page.getByRole("button", { name: "Night", exact: true }).click();
    let a = await askNight("How was the patient ventilated?");
    const events = api.events.filter((e) => /^Ventilator mode/i.test(e.label)).map((e) => e.label.replace(/^Ventilator mode:\s*/i, "").replace(/\.$/, ""));
    for (const mode of events) assert.ok(a.includes(mode), `${id}: ${mode} in ${a.slice(0, 300)}`);
    assert.ok(/changed \d+ times?/.test(a) && /\d\d:\d\d:\d\d/.test(a), a.slice(0, 300));
    const peak = Math.max(...api.physio.map((r) => r.ppeak ?? -Infinity));
    a = await askNight("What was the peak airway pressure?");
    assert.ok(a.includes(`${peak} cmH2O at `) , a.slice(0, 300));
    const low = Math.min(...probeRule(api.physio).map((r) => r.spo2 ?? Infinity));
    a = await askNight("What was the lowest SpO2?");
    assert.ok(a.includes(`Lowest SpO2 was ${low}%`), a.slice(0, 300));
    a = await askNight("Any alarms?");
    const counts = {};
    for (const alarm of api.alarms) counts[alarm.label] = (counts[alarm.label] ?? 0) + 1;
    assert.ok(a.includes(`${api.alarms.length} alarms:`), a.slice(0, 300));
    for (const [label, n] of Object.entries(counts)) assert.ok(a.includes(`${label} ${n}`), `${label} ${n}`);
    assert.ok(!/\(\d{3,}\)/.test(a), "no bare code in the chat answer");
    a = await askNight("When did the patient come onto the table and when did they leave it?");
    assert.ok(/came onto the table at \d\d:\d\d:\d\d/.test(a) && (/table was empty from \d\d:\d\d:\d\d/.test(a) === api.milestones.some((m) => m.kind === "table_empty")), a.slice(0, 300));
    // the quick questions the pack carries are still answered (authored or derived), never an error
    for (const q of api.role.quick_questions) assert.ok(!/undefined|\[object/.test(await askNight(q)), q);
  }
});
await check("VU10 no transcript: a film pack without speech shows no transcript pane, no 'not in this pack' filler and no NOW strip; packs with speech keep both", async () => {
  const noSpeech = realPacks.map((item) => item.id).filter((id) => apis[id].transcript === null && apis[id].media && apis[id].manifest.video?.kind !== "none");
  if (!noSpeech.length) skip("VU10 (no-speech part)", "no film pack without a transcript among the packs given");
  for (const id of noSpeech) {
    await load(id);
    for (const role of ["Surgeon", "PACU", "Night"]) {
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForTimeout(200);
      assert.equal(await page.locator("[data-transcript-pane]").count(), 0, `${id}/${role}: no transcript pane`);
      assert.equal(await page.locator("[data-now-strip]").count(), 0, `${id}/${role}: no NOW strip`);
      const playerText = await player().innerText();
      assert.ok(!/transcript\s*·\s*not in this pack|Even Scribe|NOW\b/i.test(playerText), `${id}/${role}: ${playerText.match(/transcript.{0,30}|Even Scribe|NOW/i)?.[0]}`);
    }
  }
  const speech = realPacks.map((item) => item.id).filter((id) => apis[id].transcript?.length);
  for (const id of speech) { await load(id); await page.getByRole("button", { name: "Night", exact: true }).click(); assert.equal(await page.locator("[data-transcript-pane]").count(), 1, `${id}: pane`); assert.equal(await page.locator("[data-now-strip]").count(), 1, `${id}: NOW strip`); }
});
await check("VU11 case selector: private packs after the public ones, in manifest order (clock start), each with its procedure label; the first listed pack opens", async () => {
  await page.goto(url, { waitUntil: "networkidle" });
  const options = await page.locator("#case-select option").evaluateAll((els) => els.map((el) => [el.value, el.innerText]));
  const privateIds = options.map((o) => o[0]).filter((id) => realPacks.some((item) => item.id === id));
  const expected = [...realPacks].sort((a, b) => (Number.isFinite(a.t0) ? a.t0 : Infinity) - (Number.isFinite(b.t0) ? b.t0 : Infinity) || a.id.localeCompare(b.id)).map((item) => item.id);
  assert.deepEqual(privateIds, expected);
  const firstPrivate = options.findIndex((o) => realPacks.some((item) => item.id === o[0]));
  assert.ok(options.slice(0, firstPrivate).every((o) => !realPacks.some((item) => item.id === o[0])), "public first");
  for (const id of VENT_IDS) {
    const label = options.find((o) => o[0] === id)[1];
    assert.ok(label.startsWith(apis[id].meta.case_label), `${id}: "${label}" vs "${apis[id].meta.case_label}"`);
  }
  assert.equal(await page.locator("#case-select").inputValue(), options[0][0], "the first listed pack is open");
});
await check("VU12 390 wide: ventilator panel stacks (tiles, traces, mode band inside the screen), no sideways scroll, in all three views of every ventilator pack", async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  for (const id of VENT_IDS) {
    await p.goto(url, { waitUntil: "networkidle" });
    await p.selectOption("#case-select", id);
    await p.waitForTimeout(600);
    for (const role of ["Surgeon", "PACU", "Night"]) {
      await p.getByRole("button", { name: role, exact: true }).click();
      await p.waitForTimeout(250);
      if (!(await p.locator("[data-vent-panel]").count())) { await p.getByRole("button", { name: /Open case film/ }).click().catch(() => undefined); await p.waitForTimeout(250); }
      const got = await p.evaluate(() => {
        const panel = document.querySelector("[data-vent-panel]");
        const r = panel?.getBoundingClientRect();
        const tiles = [...(panel?.querySelectorAll("[data-vent-tiles] > div") ?? [])].map((el) => el.getBoundingClientRect());
        return { has: Boolean(panel), left: r?.left, right: r?.right, tileRight: Math.max(...tiles.map((t) => t.right)), tops: new Set(tiles.map((t) => Math.round(t.top))).size, scroll: document.documentElement.scrollWidth };
      });
      assert.ok(got.has, `${id}/${role}: panel`);
      assert.ok(got.left >= -0.5 && got.right <= 390.5 && got.tileRight <= 390.5, `${id}/${role}: inside the screen ${JSON.stringify(got)}`);
      assert.ok(got.tops >= 2, `${id}/${role}: tiles stack on ${got.tops} rows`);
      assert.equal(got.scroll, 390, `${id}/${role}: scrollWidth ${got.scroll}`);
    }
  }
  await ctx.close();
});
await check("VU13 wide regex over the new packs' lanes, tiles, strip and chat answers: none of the withheld words", async () => {
  const wide = /pseudo|simulat|synthetic|generated|spoof|fake|demo|draft|unverified|not verified|low confidence|rule-derived|internal|real case|withheld|gateway|speaker[ _]\d|\bunknown\b/i;
  for (const id of VENT_IDS) {
    await load(id);
    for (const role of ["Surgeon", "PACU", "Night"]) {
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForTimeout(200);
      if (role === "Night") for (const q of ["How was the patient ventilated?", "Any alarms?", "What was the peak airway pressure?"]) await askNight(q);
      const text = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll("[title],[aria-label]")].flatMap((n) => [n.getAttribute("title"), n.getAttribute("aria-label")])].join("\n"));
      assert.ok(!wide.test(text), `${id}/${role}: ${text.match(wide)?.[0]}`);
    }
  }
});


// ---- demo-ui-vent addendum
await check("UA1 F8 residue: no status word on a film pane or card, track-a card text, no capitals for 'Not in this pack'", async () => {
  await mock("sim-lap-chole", noFilm);
  await load();
  for (const role of ["Surgeon", "PACU", "Night"]) {
    await page.getByRole("button", { name: role, exact: true }).click();
    await page.waitForTimeout(200);
    const body = await page.locator("body").innerText();
    assert.ok(!/film not in (this )?drop|no field clip scheduled/i.test(body), `${role}: ${body.match(/film not in.{0,12}/i)?.[0]}`);
  }
  assert.ok(await page.locator("[data-film-empty]").count() >= 1, "a plain card in place of the film");
  await unmock("sim-lap-chole");
  for (const id of ["track-a", ...realPacks.map((item) => item.id)]) {
    await load(id);
    for (const role of ["Surgeon", "PACU", "Night"]) {
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForTimeout(150);
      const body = await page.locator("body").innerText();
      assert.ok(!/NOT IN THIS PACK/.test(body), `${id}/${role}: capitals`);
      assert.ok(!/Rule: MAP below 65|configured sustained hypotension rule/.test(body), `${id}/${role}: track-a card text`);
    }
  }
  await load("track-a");
  let text = "";
  for (const role of ["Surgeon", "PACU", "Night"]) { await page.getByRole("button", { name: role, exact: true }).click(); await page.waitForTimeout(150); text += `\n${await page.locator("body").innerText()}`; }
  assert.ok(/MAP below 65/.test(text) && /sustained low pressure/i.test(text), "track-a cards read MAP below 65 / sustained low pressure");
});
await check("UA2 few speech lines: 34 lines, 6 clinical, in a long film case: the pane, the Clinical / All control, the NOW strip and the speech lane read right at 1440 and 390", async () => {
  const id = VENT_IDS[0];
  const lines = Array.from({ length: 34 }, (_, i) => ({ id: `fx-${i}`, t_rel_ms: 60000 + i * 190000, t_end_ms: 60000 + i * 190000 + 4000, role: i % 2 ? "surgeon" : "nurse", text: `Line number ${i}.`, kind: i % 6 === 0 && i < 36 ? "clinical" : "social", flags: [] }));
  const clinical = lines.filter((l) => l.kind === "clinical").length;
  assert.equal(clinical, 6);
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const ctx = await browser.newContext({ viewport: size });
    const p = await ctx.newPage();
    await p.route(`**/api/cases/${id}`, async (route) => { const json = await (await route.fetch()).json(); json.transcript = lines; json.availability.transcript = true; await route.fulfill({ json }); });
    await p.goto(url, { waitUntil: "networkidle" });
    await p.selectOption("#case-select", id);
    await p.waitForTimeout(600);
    await p.getByRole("button", { name: "Night", exact: true }).click();
    await p.waitForTimeout(300);
    assert.equal(await p.locator("[data-transcript-pane]").count(), 1);
    assert.equal(await p.locator("[data-line]").count(), clinical, "Clinical is the default and shows the 6");
    assert.match(await p.locator('[data-view="clinical"]').innerText(), /Clinical · 6/);
    await p.locator('[data-view="all"]').click();
    assert.equal(await p.locator("[data-line]").count(), 34);
    assert.equal(await p.locator("[data-now-strip]").count(), 1);
    await p.locator("[data-line]").nth(3).click();
    await p.waitForTimeout(200);
    assert.ok(Math.abs(Number(await p.locator('input[aria-label="Case time"]').first().inputValue()) - lines[3].t_rel_ms) <= 1000, "a line seeks");
    const box = await p.locator("[data-transcript-pane]").evaluate((el) => ({ h: el.getBoundingClientRect().height, scroll: document.documentElement.scrollWidth }));
    assert.ok(box.h > 40 && box.scroll === size.width, JSON.stringify(box));
    await ctx.close();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
});
await check("UA3 Surgeon view of a recorded case with no sheet opens a usable note: the generic operative-note sheet; by procedure label the matching sheet; a simulated pack gets none", async () => {
  const id = VENT_IDS.find((one) => !apis[one].manifest.note_agent) ?? VENT_IDS[0]; // a recorded case that declares no sheet
  await surgeon(id, true);
  assert.equal(await page.locator("[data-note-agent]").count(), 1, "a note block");
  assert.equal(await page.locator("[data-note-agent]").getAttribute("data-note-agent"), "generic-operative-note-v0");
  const headings = ["Pre-operative diagnosis", "Procedure performed", "Surgeon and assistants", "Anaesthesia", "Findings", "Steps of the operation", "Implants", "Specimens", "Blood loss", "Complications", "Counts", "Post-operative plan"];
  const text = await agent().innerText();
  for (const h of headings) assert.ok(text.toLowerCase().includes(h.toLowerCase()), `heading ${h}`);
  assert.equal(await agent().locator("[data-open-question]").count(), 16, "every section is an open question (12 headings plus post-operative diagnosis, drains, transfusion and antibiotic prophylaxis)");
  await page.locator("#note-pause").fill("Blood loss was 150 mL.");
  await page.getByRole("button", { name: "Commit pause" }).click();
  await page.waitForSelector("[data-note-slot=blood_loss]");
  assert.match(await agent().locator("[data-note-slot=blood_loss]").innerText(), /150 mL/);
  assert.equal(await agent().locator("[data-open-question=blood_loss]").count(), 0);
  // by label
  await page.route(`**/api/cases/${id}`, async (route) => { const json = await (await route.fetch()).json(); json.manifest.procedure = "Laparoscopic cholecystectomy"; await route.fulfill({ json }); });
  await surgeon(id, true);
  assert.equal(await page.locator("[data-note-agent]").getAttribute("data-note-agent"), "even-lap-chole-v0");
  await page.unroute(`**/api/cases/${id}`);
  await surgeon("track-a", true);
  assert.equal(await page.locator("[data-note-agent]").count(), 0, "a simulated pack with no sheet has no note block");
  const res = await fetch(`${url}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: "ua3", caseId: id, text: "Specimen sent for histopathology.", action: "commit" }) });
  assert.equal(res.status, 200);
  assert.ok(JSON.stringify(await res.json()).includes("generic-operative-note-v0"));
});


// ---- demo-ui-vent addendum 3: the film after a clip change (needs a Chrome that plays H.264 and a build that serves the lap clips)
{
  const name = "FV1 PACU, click the T+30:00 row: the film pane is lit within 3 s, the timecode does not run ahead while it is dark, and the new clip is at the target (within 1 s, readyState 2 or more) within 1.5 s";
  const exe = codecChrome();
  const base = process.env.FILM_URL;
  if (!exe || !base) skip(name, !exe ? "no codec-capable Chrome (~/.cache/cft or CHROME_PATH)" : "FILM_URL not set (base URL of a build that serves the lap clips)");
  else await check(name, async () => {
    const b = await launchCodec(exe);
    try {
      const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true })).newPage();
      await p.goto(base, { waitUntil: "load" });
      await p.waitForTimeout(4000);
      await p.getByRole("button", { name: /^PACU/ }).first().click();
      await p.waitForTimeout(3000);
      const lum = async () => {
        const buf = await p.locator("[data-film-pane]").first().screenshot();
        return p.evaluate(async (b64) => { const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode(); const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; let sum = 0; for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; return sum / (d.length / 4); }, buf.toString("base64"));
      };
      const seconds = async () => { const m = /(\d\d):(\d\d):(\d\d)/.exec(await p.locator("[data-player] .ml-auto").first().innerText()); return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]); };
      const caseSelect = await p.locator("#case-select").inputValue();
      const packJson = await (await fetch(`${base}/api/cases/${encodeURIComponent(caseSelect)}`)).json();
      const clipAt = packJson.media.fieldClips.find((clip) => clip.available && 1800000 >= clip.t_start && 1800000 < clip.t_end);
      const wanted = clipAt ? (1800000 - clipAt.t_start) / 1000 : null;
      assert.ok(wanted !== null, "a clip covers T+30:00");
      await p.getByText("Transient MAP dip recovered after anaesthetic adjustment").first().click();
      // A direct timer from the click: the first moment the film's video is within 1 s of the target, holds a frame (readyState 2 or more)
      // and is not seeking. A lit pane can be the old clip's frame, so "the pane is lit" is not the measure, and there is no later
      // path that passes: when the moment comes after 1.5 s the check fails.
      const start = Date.now();
      let reachedAt = null; let worstRunAhead = 0; let seen = null;
      while (Date.now() - start < 6000) {
        seen = await p.evaluate(() => { const v = document.querySelector("[data-film-pane] video"); return v ? { t: v.currentTime, ready: v.readyState, seeking: v.seeking } : null; });
        if (seen && Math.abs(seen.t - wanted) <= 1 && seen.ready >= 2 && !seen.seeking) { reachedAt = Date.now() - start; break; }
        worstRunAhead = Math.max(worstRunAhead, (await seconds()) - 1800);
        await p.waitForTimeout(40);
      }
      assert.ok(reachedAt !== null, `the video never got within 1 s of ${wanted} s with a frame in 6 s (last: ${JSON.stringify(seen)})`);
      assert.ok(reachedAt <= 1500, `click to the correct frame took ${reachedAt} ms (limit 1500 ms)`);
      assert.ok(worstRunAhead <= 2, `the timecode ran ${worstRunAhead} s past 00:30:00 while the clip was not at the target`);
      assert.ok(await lum() > 20, "the film pane is not lit at the target");
    } finally { await b.close(); }
  });
}
// ---- demo-noteprop: proposals, spoken questions on every sheet, NABH list, voice loop
const npState = async (caseId) => (await noteGet(caseId, "any-session")).state;
const npPost = (caseId, body, sessionId = "np-session") => post("/api/note-agent", { sessionId, caseId, ...body });
const SAYS = (() => {
  const files = ["lap-chole-beat-sheet.json", "tkr-beat-sheet.json", "open-facial-repair-beat-sheet.json", "generic-operative-note-sheet.json"];
  const lines = files.flatMap((file) => JSON.parse(readFileSync(join(root, "lib/note-agent", file), "utf8")).slots.flatMap((slot) => (slot.mouth.say ? [slot.mouth.say] : [])));
  return [...new Set(lines)];
})();
const lineIdOf = (state, from) => state.lines.find((line) => line.from === from).id;

await check("NP1 proposals: insert puts the pack's sentence in the slot with its source, time and citation ids; edit keeps them; remove offers it again", async () => {
  const id = NPC.ins;
  const before = await npState(id);
  assert.ok(!before.lines.some((line) => line.slot === "specimens"), "nothing is inserted without an action");
  const inserted = await npPost(id, { action: "insert", candidateId: "lnp-2" });
  assert.equal(inserted.status, 200, JSON.stringify(inserted.json));
  const line = inserted.json.state.lines.find((entry) => entry.from === "lnp-2");
  assert.deepEqual([line.slot, line.source, line.t_rel_ms, line.cite, line.cites], ["specimens", "heard", 600000, "np-2", ["np-2"]]);
  const edited = await npPost(id, { action: "edit", lineId: line.id, text: "Gallbladder sent for histopathology.", expectedText: line.text });
  assert.equal(edited.status, 200);
  const after = edited.json.state.lines.find((entry) => entry.id === line.id);
  assert.deepEqual([after.text, after.source, after.t_rel_ms, after.cites, after.from], ["Gallbladder sent for histopathology.", "heard", 600000, ["np-2"], "lnp-2"]);
  assert.match(edited.json.state.draftNote, /Gallbladder sent for histopathology\./);
  assert.equal((await npPost(id, { action: "edit", lineId: line.id, text: "  ", expectedText: "Gallbladder sent for histopathology." })).status, 400);
  assert.equal((await npPost(id, { action: "edit", lineId: "n999", text: "x", expectedText: "x" })).status, 409);
  const removed = await npPost(id, { action: "remove", lineId: line.id });
  assert.equal(removed.status, 200);
  assert.ok(!removed.json.state.lines.some((entry) => entry.from === "lnp-2"));
  assert.equal(removed.json.state.slots.specimens, "empty");
  assert.equal((await npPost(id, { action: "insert", candidateId: "lnp-2" })).status, 200, "offered again after removal");
  assert.equal((await npPost(id, { action: "insert", candidateId: "lnope" })).status, 400, "only the pack's sentences");
  assert.equal((await npPost(id, { action: "insert", candidateId: "lnp-4" })).status, 400, "a non-clinical line is not a proposal");
});
await check("NP2 not placed: a clinical line that fits no section needs a section; it can be sent to any section", async () => {
  const id = NPC.place;
  assert.equal((await npPost(id, { action: "insert", candidateId: "lnp-3" })).status, 400, "no section named");
  assert.equal((await npPost(id, { action: "insert", candidateId: "lnp-3", slot: "no_such_slot" })).status, 400);
  const placed = await npPost(id, { action: "insert", candidateId: "lnp-3", slot: "complications" });
  assert.equal(placed.status, 200);
  const line = placed.json.state.lines.find((entry) => entry.from === "lnp-3");
  assert.deepEqual([line.slot, line.cites], ["complications", ["np-3"]]);
});
await check("NP3 N3 N4 questions: only for required elements the note and the record leave empty, in the order a surgeon dictates (team and anaesthesia first), three at most; the answer goes in the slot asked about", async () => {
  const id = NPC.ask;
  const asked = [];
  let res = await npPost(id, { action: "ask" });
  assert.equal(res.status, 200);
  for (let n = 0; n < 4; n += 1) {
    const slot = res.json.state.pendingQuestionSlot;
    if (!res.json.say) { assert.equal(slot, null); break; }
    asked.push([slot, res.json.say]);
    assert.ok(SAYS.includes(res.json.say));
    const reply = { surgeon_assistants: "Dr Rao and Dr Mehta assisted me.", anaesthesia: "General anaesthesia with an oral tube.", pre_op_diagnosis: "The pre-operative diagnosis was symptomatic gallstones." }[slot];
    res = await npPost(id, { text: reply });
    assert.equal(res.status, 200);
    assert.ok(res.json.state.lines.some((line) => line.slot === asked[n][0] && line.text === reply), "the answer is in the slot it asked about");
  }
  assert.deepEqual(asked.map(([slot]) => slot), ["surgeon_assistants", "anaesthesia", "pre_op_diagnosis"], "dictation order, 3 at most");
  assert.equal(res.json.say, null, "the cap holds");
  assert.equal(res.json.state.questionsAsked, 3);
  // The record holds findings and the post-operative plan (seed), specimens and counts (waiting sentences), the procedure (meta): never asked.
  for (const slot of ["findings", "specimens", "counts", "postop_plan", "procedure_performed"]) assert.ok(!asked.some(([asked_]) => asked_ === slot), slot);
  const first = await npPost(NPC.ask2, { action: "ask" });
  assert.equal(first.json.say, "Who assisted you?");
  const again = await npPost(NPC.ask2, { action: "ask" });
  assert.equal(again.json.say, "Who assisted you?", "a waiting question is repeated");
  assert.equal(again.json.state.questionsAsked, 1, "and not counted twice");
});
await check("NP3b N4 what meta and the manifest hold is never asked: the procedure and the named team are offered as sentences to confirm", async () => {
  const id = "np-held";
  const res = await npPost(id, { action: "ask" });
  assert.equal(res.status, 200);
  // team (meta), anaesthesia and pre-operative diagnosis (seed), procedure (meta) and findings (seed) are held: the first question is the implants
  assert.equal(res.json.state.pendingQuestionSlot, "implants", `asked ${res.json.state.pendingQuestionSlot}`);
  const procedure = await npPost(id, { action: "insert", candidateId: "mprocedure" });
  assert.equal(procedure.status, 200, JSON.stringify(procedure.json));
  const line = procedure.json.state.lines.find((entry) => entry.from === "mprocedure");
  assert.deepEqual([line.slot, line.text, line.source, line.t_rel_ms], ["procedure_performed", "Laparoscopic cholecystectomy.", "ot_note", null]);
  const team = await npPost(id, { action: "insert", candidateId: "mteam" });
  assert.equal(team.status, 200, JSON.stringify(team.json));
  assert.equal(team.json.state.lines.find((entry) => entry.from === "mteam").text, "Surgeon: Test Surgeon; Anaesthetist: Test Anaesthetist.");
});
await check("NP4 every sheet speaks: the knee, open facial and generic sheets ask for what they lack; no question on a slot the record holds", async () => {
  const asked = async (caseId) => {
    const res = await post("/api/note-agent", { sessionId: `np-sheet-${caseId}`, caseId, action: "ask" });
    assert.equal(res.status, 200, caseId);
    return res.json;
  };
  const knee = await asked("seeded-note-d");
  assert.ok(knee.say && SAYS.includes(knee.say), `knee: ${knee.say}`);
  assert.notEqual(knee.state.pendingQuestionSlot, "anaesthesia", "the record holds anaesthesia");
  if (haveOpen) { const open = await asked(OPEN); assert.ok(open.say && SAYS.includes(open.say), `open: ${open.say}`); }
  if (haveTkr) { const real = await asked(TKR); assert.ok(real.say && SAYS.includes(real.say), `tkr: ${real.say}`); for (const held of ["implant", "blood_loss", "drain", "anaesthesia", "indication_side"]) assert.notEqual(real.state.pendingQuestionSlot, held, held); }
});
await check("NP5 speech route (no key): says only a sheet's own lines; any other text is refused", async () => {
  for (const text of [SAYS[0], SAYS.at(-1)]) assert.equal((await post("/api/note-agent/speech", { text })).status, 503, "an allowed line reaches the key check");
  for (const body of [{ text: "Read this out loud." }, { text: `${SAYS[0]} ` }, { text: "" }, {}, { text: 5 }, { text: null }, { text: ["What was the blood loss?"] }]) assert.equal((await post("/api/note-agent/speech", body)).status, 400, JSON.stringify(body));
  assert.equal((await post("/api/note-agent/speech", "{", true)).status, 400);
});
await check("NP6 speech route (key present, upstream stood in): every say line of every sheet is voiced, nothing else", async () => {
  const keyedPost = (body) => fetch(`${keyedUrl}/api/note-agent/speech`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const before = stubCalls.length;
  assert.ok(SAYS.length > 30, `${SAYS.length} lines`);
  for (const text of SAYS) { const res = await keyedPost({ text }); assert.equal(res.status, 200, text); assert.equal(res.headers.get("content-type"), "audio/mpeg"); }
  assert.equal(stubCalls.length - before, SAYS.length);
  for (const text of ["Read this out loud.", "What was the blood loss", "Patient name please?"]) assert.equal((await keyedPost({ text })).status, 400, text);
  assert.equal(stubCalls.length - before, SAYS.length, "a refused text never reaches the upstream");
});
await check("NP7 a signed note is closed: insert, edit, remove and ask change nothing", async () => {
  const id = NPC.sign;
  assert.equal((await npPost(id, { action: "insert", candidateId: "lnp-2" })).status, 200);
  assert.equal((await npPost(id, { action: "sign" })).status, 200, "Sign is not held back by empty required elements");
  const before = JSON.stringify(await npState(id));
  const lineId = JSON.parse(before).lines[0].id;
  for (const body of [{ action: "insert", candidateId: "lnp-5" }, { action: "edit", lineId, text: "Changed.", expectedText: "x" }, { action: "remove", lineId }, { action: "ask" }, { action: "dismiss" }, { text: "More words." }]) assert.equal((await npPost(id, body)).status, 409, JSON.stringify(body));
  assert.equal(JSON.stringify(await npState(id)), before);
  assert.ok(JSON.parse(before).lines.find((line) => line.from === "lnp-2").cites.includes("np-2"), "the signed note keeps its citation ids");
});
await check("N1 a question that is not on screen never takes the next sentence: the waiting question comes back after a reload; words that belong to another section go there and the question keeps waiting", async () => {
  const id = NPC.reload;
  const asked = await npPost(id, { action: "ask" });
  assert.equal(asked.json.say, "Who assisted you?");
  // a reload keeps the tab's session id and sees the waiting question; another session does not (the question is the asker's)
  const loaded = (await noteGet(id, "np-session")).state;
  assert.equal(loaded.pendingQuestionSlot, "surgeon_assistants");
  assert.equal((await noteGet(id, "after-reload")).state.pendingQuestionSlot, null, "another session was never asked");
  // the words are about blood loss and a drain: they are not the answer to "Who assisted you?"
  const said = await npPost(id, { text: "Blood loss was about 50 ml and no drain was left." });
  assert.equal(said.status, 200);
  assert.ok(!said.json.state.lines.some((line) => line.slot === "surgeon_assistants"), "nothing was filed under the question");
  assert.ok(said.json.state.lines.some((line) => line.slot === "blood_loss" && /50 ml/.test(line.text)), "the words went to their own section");
  assert.equal(said.json.state.pendingQuestionSlot, "surgeon_assistants", "the question keeps waiting");
  const answered = await npPost(id, { text: "Dr Rao assisted me with a scrub nurse." });
  assert.ok(answered.json.state.lines.some((line) => line.slot === "surgeon_assistants" && /Rao/.test(line.text)), "the answer is filed under its question");
  assert.equal(answered.json.say, "What anaesthesia was used?", "the next question follows the answer");
});
await check("N1 on the screen: Talk shows the question; after a reload the same question is still shown; typing the answer files it under that question", async () => {
  const id = NPC.type;
  await surgeon(id, true);
  await agent().waitFor();
  await page.getByRole("button", { name: /Talk operative note/ }).click();
  await agent().locator("[data-question]").waitFor();
  assert.equal(await agent().locator("[data-question]").innerText(), "Who assisted you?");
  await surgeon(id);
  await agent().waitFor();
  await agent().locator("[data-question]").waitFor({ timeout: 4000 });
  assert.equal(await agent().locator("[data-question]").innerText(), "Who assisted you?", "the waiting question is shown after a reload");
  await page.locator("#note-pause").fill("Dr Rao assisted me with a scrub nurse.");
  await page.getByRole("button", { name: "Commit pause" }).click();
  await page.waitForSelector("[data-note-slot=surgeon_assistants]");
  assert.match(await agent().locator("[data-note-slot=surgeon_assistants]").innerText(), /Rao/);
});
await check("N1 Stop withdraws the waiting question: it leaves the screen and the server, is not counted, and the next sentence is placed by its words", async () => {
  const b = await launch();
  try {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => {
      // a recogniser that listens to nothing: Talk turns into Stop
      class Fake { constructor() { this.continuous = false; this.interimResults = false; } start() {} stop() {} }
      window.webkitSpeechRecognition = Fake;
      window.SpeechRecognition = Fake;
    });
    const p = await ctx.newPage();
    await p.goto(url, { waitUntil: "networkidle" });
    await p.selectOption("#case-select", NPC.stop);
    await p.getByRole("button", { name: "Surgeon", exact: true }).click();
    await p.getByRole("button", { name: /Talk operative note/ }).click();
    await p.locator("[data-question]").waitFor();
    const tabId = await p.evaluate((key) => sessionStorage.getItem(key), `ot-note-agent:session:${NPC.stop}`);
    assert.ok(tabId, "the tab has a session id");
    assert.equal((await noteGet(NPC.stop, tabId)).state.pendingQuestionSlot, "surgeon_assistants");
    await p.getByRole("button", { name: /Stop listening/ }).click();
    await p.waitForFunction(() => !document.querySelector("[data-question]"));
    const state = (await noteGet(NPC.stop, tabId)).state;
    assert.equal(state.pendingQuestionSlot, null, "no question waits on the server");
    assert.equal(state.questionsAsked, 0, "a withdrawn question is not counted");
    assert.equal(state.slots.surgeon_assistants, "empty");
    const typed = await npPost(NPC.stop, { text: "Specimen sent for histopathology in formalin." }, tabId);
    assert.ok(!typed.json.state.lines.some((line) => line.slot === "surgeon_assistants"), "nothing is filed under a withdrawn question");
    await ctx.close();
  } finally { await b.close(); }
});
await check("N2 edit and remove address a sentence by a stable id: a stale view is refused and nothing else changes; an id is never reused; a position is not an address", async () => {
  const id = NPC.stale;
  assert.equal((await npPost(id, { action: "insert", candidateId: "lnp-2" })).status, 200);
  const two = await npPost(id, { action: "insert", candidateId: "lnp-5" });
  const ids = two.json.state.lines.map((line) => line.id);
  assert.ok(ids.every((value) => /^n\d+$/.test(value)) && new Set(ids).size === ids.length, ids.join());
  const specimens = lineIdOf(two.json.state, "lnp-2");
  const counts = lineIdOf(two.json.state, "lnp-5");
  // tab B removes the specimens sentence; tab A (stale) then acts on it
  const removed = await npPost(id, { action: "remove", lineId: specimens });
  assert.equal(removed.status, 200);
  const after = JSON.stringify(removed.json.state);
  for (const body of [{ action: "remove", lineId: specimens }, { action: "edit", lineId: specimens, text: "Changed.", expectedText: "x" }, { action: "remove", lineId: "n9999" }, { action: "remove", index: 1 }, { action: "edit", index: 1, text: "Changed.", expectedText: "x" }, { action: "remove" }]) {
    assert.equal((await npPost(id, body)).status, 409, JSON.stringify(body));
  }
  assert.equal(JSON.stringify(await npState(id)), after, "a refused request changes nothing");
  assert.equal(lineIdOf(await npState(id), "lnp-5"), counts, "the other sentence keeps its id");
  // an id is not reused after a removal
  const again = await npPost(id, { action: "insert", candidateId: "lnp-2" });
  const reborn = lineIdOf(again.json.state, "lnp-2");
  assert.notEqual(reborn, specimens);
  assert.ok(![counts, specimens].includes(reborn));
  // a new tab's view of the note (a different session id) addresses the same sentences
  assert.equal((await npPost(id, { action: "edit", lineId: counts, text: "Counts are correct.", expectedText: two.json.state.lines.find((line) => line.id === counts).text }, "second-tab")).status, 200);
});
await check("N2 on the screen: a view that is out of date is refused with a message, the note is reloaded, and no other sentence is removed", async () => {
  const id = NPC.uistale;
  assert.equal((await npPost(id, { action: "insert", candidateId: "lnp-2" })).status, 200);
  const both = await npPost(id, { action: "insert", candidateId: "lnp-5" });
  await surgeon(id, true);
  await agent().waitFor();
  await agent().locator("[data-note-slot=specimens] [data-note-remove]").waitFor();
  // another tab removes the specimens sentence
  assert.equal((await npPost(id, { action: "remove", lineId: lineIdOf(both.json.state, "lnp-2") })).status, 200);
  await agent().locator("[data-note-slot=specimens] [data-note-remove]").click();
  await agent().locator('[role=alert]').waitFor();
  assert.match(await agent().locator('[role=alert]').innerText(), /no longer in the note/);
  const state = await npState(id);
  assert.ok(state.lines.some((line) => line.from === "lnp-5"), "the counts sentence is still in the note");
  await page.waitForFunction(() => !document.querySelector("[data-note-slot=specimens]"));
  assert.equal(await agent().locator("[data-note-slot=counts] [data-note-line]").count(), 1, "the screen shows the note as it is");
});
await check("N9 a signed note is closed for the case, not the tab: another session sees it signed, every route refuses it, and a second tab shows no edit controls", async () => {
  const id = NPC.tab;
  assert.equal((await npPost(id, { action: "insert", candidateId: "lnp-2" }, "tab-a")).status, 200);
  assert.equal((await npPost(id, { action: "sign" }, "tab-a")).status, 200);
  const other = (await noteGet(id, "tab-b")).state;
  assert.equal(other.signed, true, "another session sees the signed note");
  assert.ok(other.lines.some((line) => line.from === "lnp-2"));
  const lineId = other.lines[0].id;
  for (const body of [{ text: "More words." }, { action: "insert", candidateId: "lnp-5" }, { action: "edit", lineId, text: "x", expectedText: "x" }, { action: "remove", lineId }, { action: "ask" }]) assert.equal((await npPost(id, body, "tab-b")).status, 409, JSON.stringify(body));
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const p = await ctx.newPage();
    await p.goto(url, { waitUntil: "networkidle" });
    await p.selectOption("#case-select", id);
    await p.getByRole("button", { name: "Surgeon", exact: true }).click();
    await p.locator("[data-note-agent]").waitFor();
    await p.getByRole("button", { name: "Signed" }).waitFor({ timeout: 5000 });
    assert.equal(await p.locator("[data-note-remove],[data-note-edit-open],#note-pause").count(), 0, "a second tab has no edit controls");
    assert.equal(await p.getByRole("button", { name: "Signed" }).isDisabled(), true);
  } finally { await ctx.close(); }
});

await check("NP8 N6 the screen: proposals per section with source and room-clock time, sections with nothing marked, not placed list, no ids or status words, no overflow at 1440 and 390 (the knee's Not placed list open too)", async () => {
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await npOpen(NPC.view);
    const text = await agent().innerText();
    const attrs = await agent().evaluate((el) => [...el.querySelectorAll("[title],[aria-label],[placeholder]")].map((n) => [n.title, n.getAttribute("aria-label"), n.getAttribute("placeholder")].join(" ")).join(" "));
    assert.ok(!/\b(?:draft|suggest|AI)\b|\bnp-\d|\b[rt]-t?\d{4,}|\bundefined\b|\bnull\b|\bNaN\b|\bmprocedure\b/i.test(`${text} ${attrs}`), `${text.match(/\b(?:draft|suggest|AI)\b|\bnp-\d|\bundefined\b|\bnull\b|\bNaN\b/i)?.[0]}`);
    const spec = agent().locator("[data-proposal-slot=specimens]");
    assert.equal(await spec.locator("[data-proposal]").count(), 1);
    assert.equal(await spec.locator("[data-source-mark=heard]").count(), 1);
    assert.match(await spec.innerText(), /\b\d\d:\d\d\b/, "room-clock time");
    assert.ok((await agent().locator("[data-proposal-slot][data-no-candidate]").count()) >= 5, "sections with nothing are marked");
    assert.equal(await agent().locator("[data-proposal-slot=steps]").getAttribute("data-no-candidate"), "true");
    assert.match(await agent().locator("[data-not-placed] summary").innerText(), /Not placed · 1$/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no overflow at ${size.width}`);
    const wide = await agent().evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    assert.ok(wide, `note block overflows at ${size.width}`);
  }
  // N6: the knee's Not placed list open at 390: every row's Send to menu ends inside the screen
  await page.setViewportSize({ width: 390, height: 844 });
  await npOpen("np-knee");
  await agent().locator("[data-not-placed] summary").click();
  await agent().locator("[data-proposal-menu]").first().waitFor();
  assert.ok((await agent().locator("[data-proposal-menu]").count()) >= 1, "a row with a menu is on screen");
  const over = await page.evaluate(() => [...document.querySelectorAll("[data-note-agent] *")].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5 && el.getClientRects().length).map((el) => el.tagName + (el.getAttribute("data-proposal-menu") ? "[menu]" : "")).slice(0, 5));
  assert.deepEqual(over, [], "elements past the right edge");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.ok(await agent().evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "note block overflows with the list open");
  await page.setViewportSize({ width: 1440, height: 900 });
});
await check("NP9 N5 insert, edit, remove on the screen; the time seeks; a not-placed line goes to a section by the menu and by drag; a drag reaches every section the menu does; the list shrinks", async () => {
  await npOpen(NPC.act);
  await agent().locator("[data-proposal-insert=lnp-2]").click();
  await agent().locator("[data-note-slot=specimens] [data-note-line]").waitFor();
  assert.equal(await agent().locator("[data-proposal=lnp-2]").count(), 0, "an inserted sentence leaves the waiting list");
  const line = agent().locator("[data-note-slot=specimens] [data-note-line]");
  assert.equal(await line.getAttribute("data-cites"), "np-2");
  await line.click();
  await page.waitForTimeout(250);
  assert.equal(await caseTime(), 600000 / 1000 * 1000, "clicking the time seeks");
  await agent().locator("[data-note-slot=specimens] [data-note-edit-open]").click();
  await agent().locator("[data-note-edit]").fill("Gallbladder sent for histopathology.");
  await agent().getByRole("button", { name: "Save" }).click();
  await page.waitForFunction(() => document.body.innerText.includes("Gallbladder sent for histopathology."));
  assert.equal(await agent().locator("[data-note-slot=specimens] [data-note-line]").getAttribute("data-cites"), "np-2", "citation ids survive the edit");
  await agent().locator("[data-note-slot=specimens] [data-note-remove]").click();
  await agent().locator("[data-proposal=lnp-2]").waitFor();
  assert.equal(await agent().locator("[data-note-slot=specimens]").count(), 0);
  // not placed: by the menu
  await agent().locator("[data-not-placed] summary").click();
  await agent().locator("[data-proposal-menu=lnp-3]").selectOption("complications");
  await agent().locator("[data-note-slot=complications] [data-note-line]").waitFor();
  assert.match(await agent().locator("[data-note-slot=complications]").innerText(), /Pressure is holding/);
  assert.match(await agent().locator("[data-not-placed] summary").innerText(), /Not placed · 0$/);
  // a waiting sentence dragged to a section that has nothing
  await agent().locator("[data-proposal=lnp-5]").dragTo(agent().locator("[data-proposal-slot=steps]"));
  await agent().locator("[data-note-slot=steps] [data-note-line]").waitFor();
  assert.match(await agent().locator("[data-note-slot=steps]").innerText(), /counts are correct/);
  // N5: the Send to menu offers every section; so does a drag. Findings already holds a sentence and has none waiting.
  const menu = await agent().locator("[data-proposal-menu]").count();
  const sections = await agent().evaluate((el) => el.querySelectorAll("[data-proposal-slot]").length);
  assert.ok(menu === 0 || sections >= 12, `${sections} drop targets`);
  assert.equal(await agent().locator("[data-proposal-slot=findings] [data-proposal]").count(), 0, "findings has nothing waiting");
  await agent().locator("[data-proposal=lnp-2]").dragTo(agent().locator("[data-proposal-slot=findings]"));
  await page.waitForFunction(() => [...document.querySelectorAll("[data-note-slot=findings] [data-note-line]")].some((n) => /histopathology/.test(n.textContent)));
  assert.equal(await agent().locator("[data-proposal=lnp-2]").count(), 0);
});
await check("NP10 NABH: the list names exactly the required elements that are empty; a tap jumps to the section; Sign stays open; signing closes the list and the controls", async () => {
  await npOpen(NPC.nabh);
  const listed = async () => (await agent().locator("[data-nabh-missing]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-nabh-missing")))).sort();
  assert.deepEqual(await listed(), ["anaesthesia", "complications", "counts", "drains", "ebl", "implants", "postop_diagnosis", "preop_diagnosis", "procedure", "specimens", "team"]);
  assert.ok(!/NABH|complian|standard|clause/i.test(await agent().innerText()), "the screen never names a standard");
  await agent().locator("[data-proposal=lnp-2]").locator("[data-proposal-insert]").click();
  await agent().locator("[data-note-slot=specimens]").waitFor();
  assert.ok(!(await listed()).includes("specimens"), "an inserted sentence takes the element off the list");
  await agent().locator('[data-nabh-missing="implants"]').click();
  await page.waitForTimeout(1200);
  const near = await agent().locator("[data-proposal-slot=implants]").evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
  assert.ok(near, "the tap brought the section into view");
  assert.ok(await agent().getByRole("button", { name: /^Sign$/ }).isEnabled(), "Sign is not blocked");
  await agent().getByRole("button", { name: /^Sign$/ }).click();
  await page.waitForFunction(() => !document.querySelector("[data-nabh]") && !document.querySelector("[data-proposals]"));
  assert.equal(await agent().locator("[data-note-remove],[data-note-edit-open]").count(), 0, "a signed note has no edit controls");
  assert.ok((await agent().locator("[data-note-line][data-cites]").count()) >= 1, "the signed note still shows where sentences came from");
  assert.equal(await agent().locator("[data-note-line][data-source=heard]").first().isVisible(), true);
});
await check("NP11 voice loop, typed fallback (plain http, no key): Talk shows the first question; the typed answer goes in its slot; the next question follows; three at most", async () => {
  await npOpen(NPC.voice);
  await page.getByRole("button", { name: /Talk operative note/ }).click();
  await agent().locator("[data-question]").waitFor();
  assert.equal(await agent().locator("[data-question]").innerText(), "Who assisted you?");
  await page.locator("#note-pause").fill("Dr Rao assisted me with a scrub nurse.");
  await page.getByRole("button", { name: "Commit pause" }).click();
  await page.waitForSelector("[data-note-slot=surgeon_assistants]");
  assert.match(await agent().locator("[data-note-slot=surgeon_assistants]").innerText(), /Dr Rao assisted/);
  await page.waitForFunction(() => document.querySelector("[data-question]")?.textContent === "What anaesthesia was used?");
});
await check("NP12 voice loop, key present: Talk asks, the question is voiced through the speech route, then listening is attempted; the answer lands in its slot", async () => {
  const b = await launch();
  try {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    const order = [];
    p.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/api/note-agent")) order.push(`${r.method()} ${u.pathname}${r.postData()?.includes('"action":"ask"') ? " ask" : ""}`); });
    await p.route("**/api/note-agent/speech-token", (route) => route.fulfill({ status: 503, json: { available: false } }));
    await p.goto(keyedUrl, { waitUntil: "networkidle" });
    await p.selectOption("#case-select", NPC.keyed);
    await p.getByRole("button", { name: "Surgeon", exact: true }).click();
    await p.waitForTimeout(600);
    await p.getByRole("button", { name: /Talk operative note/ }).click();
    await p.locator("[data-question]").waitFor();
    await p.waitForFunction(() => document.querySelector("[data-question]")?.textContent === "Who assisted you?");
    await p.waitForTimeout(800);
    const iAsk = order.findIndex((entry) => entry.endsWith(" ask"));
    const iSpeech = order.findIndex((entry) => entry === "POST /api/note-agent/speech");
    const iToken = order.findIndex((entry) => entry === "POST /api/note-agent/speech-token");
    assert.ok(iAsk >= 0 && iSpeech > iAsk && iToken > iSpeech, `ask, then speech, then listening: ${order.join(" | ")}`);
    await p.locator("#note-pause").fill("Dr Rao assisted me with a scrub nurse.");
    await p.getByRole("button", { name: "Commit pause" }).click();
    await p.waitForSelector("[data-note-slot=surgeon_assistants]");
    await ctx.close();
  } finally { await b.close(); }
});

// ---- demo-noteprop addendum 2: the lap chole wording, the film, the pack prose
await check("G13 the page's first pack is not sought again when its fetch returns late: a seek the user made stays", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const p = await ctx.newPage();
    await p.route("**/api/cases/sim-lap-chole", async (route) => { await new Promise((resolve) => setTimeout(resolve, 2500)); await route.continue(); });
    await p.goto(url, { waitUntil: "domcontentloaded" });
    const range = p.locator('input[aria-label="Case time"]').first();
    await range.waitFor();
    const first = (await (await fetch(`${url}/api/cases/sim-lap-chole`)).json()).clips[0].t_start;
    const target = first === 1500000 ? 1560000 : 1500000;
    await range.fill(String(target));
    await p.waitForTimeout(300);
    assert.equal(Number(await range.inputValue()), target, "the seek took");
    await p.waitForTimeout(3500);
    assert.equal(Number(await range.inputValue()), target, "the late fetch did not move the clock back");
  } finally { await ctx.close(); }
});
await check("G6 the snapshot canvas is hidden when the playhead leaves every clip", async () => {
  await mock("sim-lap-chole", (j) => {
    j.media.fieldProxy = { available: false, url: "" };
    j.media.fieldClips = [{ filename: "gap.mp4", t_start: 600000, t_end: 603000, available: true, url: "/fake/tiny.mp4" }];
    j.availability.mediaField = true; j.availability.field = true;
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await load();
    const range = page.locator('input[aria-label="Case time"]').first();
    await range.fill("601000");
    await page.locator("[data-film-pane] video").waitFor();
    // the state a replaced clip leaves behind: the last picture shown on the canvas
    await page.locator("[data-film-snapshot]").evaluate((el) => { el.style.visibility = "visible"; });
    await range.fill("900000");
    await page.waitForFunction(() => !document.querySelector("[data-film-pane] video"));
    await page.waitForTimeout(200);
    assert.equal(await page.locator("[data-film-snapshot]").evaluate((el) => getComputedStyle(el).visibility), "hidden");
  } finally { await unmock("sim-lap-chole"); }
});
await check("G11 G12 film cards print no clip source and the film has no caption model line", async () => {
  await mock("sim-lap-chole", (j) => { withFilm(j); j.clips.forEach((clip) => { clip.source = "FIELD-MEDIA-DROP"; }); j.captions.model = "Gemini 3.8 Flash"; });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    let cards = 0;
    for (const role of ["Surgeon", "PACU", "Night"]) {
      await load();
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForTimeout(400);
      cards += await page.locator("[data-film-card]").count();
      const text = await page.locator("body").innerText();
      assert.ok(!/FIELD-MEDIA-DROP/.test(text), `${role}: a clip source id is on screen`);
      assert.ok(!/Captions ·|Gemini/.test(text) && (await page.locator("[data-caption-model]").count()) === 0, `${role}: a caption model line`);
    }
    assert.ok(cards > 0, "film cards were on screen");
  } finally { await unmock("sim-lap-chole"); }
});
await check("G7 pack prose that names an alarm shows no device code on any role screen", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let rows = 0;
  for (const role of ["Surgeon", "PACU", "Night"]) {
    await load("np-code-prose");
    await page.getByRole("button", { name: role, exact: true }).click();
    await page.waitForTimeout(400);
    const text = await page.locator("body").innerText();
    assert.ok(!/150038/.test(text), `${role}: a device code is on screen`);
    rows += (text.match(/NIBP high alarm, medium priority/g) ?? []).length;
  }
  assert.ok(rows > 0, "the alarm prose was shown, without its code");
});

// ---- demo-noteprop addendum 3: N11-N17 (the reviewer's scenarios)
const spawnServer = (extraPort, env) => spawn("npx", ["next", "start", "-p", String(extraPort), "-H", "127.0.0.1"], { cwd: root, env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ...env }, stdio: "ignore", detached: true });
const waitUp = async (base) => { for (let i = 0; i < 80; i += 1) { try { if ((await fetch(base)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 500)); } throw new Error(`${base} did not start`); };
const stopServer = (child) => new Promise((resolve) => { try { process.kill(-child.pid); } catch {} setTimeout(resolve, 800); });
const lineIn = (state, slot) => state.lines.filter((line) => line.slot === slot);

await check("N32 a true answer with a stall phrase inside is never lost: it is kept (placed or in Not placed) and the question keeps waiting; a bare stall or a request to staff is still nothing", async () => {
  const id = "np-n32";
  await npPost(id, { action: "ask" }, "surgeon-1");
  const kept = await npPost(id, { text: "Dr Rao assisted, I don't remember the scrub nurse." }, "surgeon-1");
  assert.equal(kept.status, 200);
  assert.equal(kept.json.state.pendingQuestionSlot, "surgeon_assistants", "the question keeps waiting");
  const held = [...kept.json.state.lines.map((line) => line.text), ...(kept.json.state.unplaced ?? []).map((item) => item.text)].join(" | ");
  assert.ok(/Rao/.test(held), `the words are kept: ${held}`);
  const before = (kept.json.state.unplaced ?? []).length + kept.json.state.lines.length;
  for (const text of ["Nahi pata.", "Ask Dr Rao.", "No, not yet.", "Yes please, suction."]) {
    const got = await npPost(id, { text }, "surgeon-1");
    assert.equal(got.status, 200, text);
    assert.equal((got.json.state.unplaced ?? []).length + got.json.state.lines.length, before, `${text}: nothing kept, nothing filed`);
    assert.equal(got.json.state.pendingQuestionSlot, "surgeon_assistants", text);
  }
});

await check("N11 filler is not an answer: 'Okay, give me one second.' after a team question files nothing and the question keeps waiting; an answer with a name does fill the slot; words that fit no section wait in Not placed", async () => {
  const id = "np-n11";
  const asked = await npPost(id, { action: "ask" }, "surgeon-1");
  assert.equal(asked.json.state.pendingQuestionSlot, "surgeon_assistants");
  const count = asked.json.state.questionsAsked;
  for (const filler of ["Okay, give me one second.", "Hmm.", "Okay.", "One second please", "um, yeah"]) {
    const got = await npPost(id, { text: filler }, "surgeon-1");
    assert.equal(got.status, 200, filler);
    assert.equal(got.json.state.pendingQuestionSlot, "surgeon_assistants", `${filler}: the question keeps waiting`);
    assert.equal(got.json.say, null, `${filler}: no next question`);
    assert.equal(got.json.state.questionsAsked, count);
    assert.ok(!got.json.state.lines.some((line) => /second|hmm|okay|yeah/i.test(line.text)), `${filler}: filler is not in the note`);
    assert.equal(lineIn(got.json.state, "surgeon_assistants").length, 0, `${filler}: nothing under the team question`);
  }
  // words that belong to another section go there, and the question still waits
  const other = await npPost(id, { text: "Specimen sent for histopathology in formalin." }, "surgeon-1");
  assert.equal(other.json.state.pendingQuestionSlot, "surgeon_assistants");
  assert.equal(lineIn(other.json.state, "surgeon_assistants").length, 0);
  assert.equal(lineIn(other.json.state, "specimens").length, 1);
  // words that fit no section and are no answer: kept in Not placed, not in the note
  const none = await npPost(id, { text: "The weather outside is lovely today." }, "surgeon-1");
  assert.equal(none.json.state.pendingQuestionSlot, "surgeon_assistants");
  assert.equal(none.json.state.lines.length, other.json.state.lines.length, "nothing filed");
  assert.equal(none.json.state.unplaced.length, 1);
  assert.match(none.json.state.unplaced[0].text, /weather/);
  // sent to a section from the Not placed list, it is a sentence of the note and leaves the list
  const sent = await npPost(id, { action: "insert", candidateId: none.json.state.unplaced[0].id, slot: "findings" }, "surgeon-1");
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  assert.equal(sent.json.state.unplaced.length, 0);
  assert.ok(lineIn(sent.json.state, "findings").some((line) => /weather/.test(line.text)));
  // a name is an answer
  const answer = await npPost(id, { text: "Dr Rao and Dr Mehta assisted me." }, "surgeon-1");
  assert.equal(lineIn(answer.json.state, "surgeon_assistants").length, 1);
  assert.match(lineIn(answer.json.state, "surgeon_assistants")[0].text, /Rao/);
  assert.ok(answer.json.say, "the next question follows the answer");
  // what the next question asks for, said in its own words, is its answer
  const next = answer.json.state.pendingQuestionSlot;
  assert.equal(next, "anaesthesia");
  const negative = await npPost(id, { text: "General anaesthesia with an oral tube." }, "surgeon-1");
  assert.equal(lineIn(negative.json.state, next).length, 1, "an answer in the asked section's own words is filed under it");
});

await check("N12 the waiting question belongs to the session that asked: another tab's words are not filed under it and do not trigger the next question; the asker's question and count are untouched", async () => {
  const id = "np-n12";
  const a = await npPost(id, { action: "ask" }, "tab-a");
  assert.equal(a.json.state.pendingQuestionSlot, "surgeon_assistants");
  const seenByB = (await noteGet(id, "tab-b")).state;
  assert.equal(seenByB.pendingQuestionSlot, null, "tab B was never asked");
  assert.equal(seenByB.questionsAsked, 0);
  // B dictates a sentence that fits no section, and another that is a value
  for (const words of ["The patient went to the recovery room and was stable.", "Blood loss about 150 mL."]) {
    const b = await npPost(id, { text: words }, "tab-b");
    assert.equal(b.status, 200);
    assert.equal(b.json.say, null, "B's dictation does not trigger a question");
    assert.equal(b.json.state.pendingQuestionSlot, null);
    assert.equal(b.json.state.questionsAsked, 0);
    assert.equal(lineIn(b.json.state, "surgeon_assistants").length, 0, "nothing of B's is filed under A's question");
  }
  // A's question is still waiting, with its count, and A's answer fills it
  const stillA = (await noteGet(id, "tab-a")).state;
  assert.equal(stillA.pendingQuestionSlot, "surgeon_assistants");
  assert.equal(stillA.questionsAsked, 1);
  const answer = await npPost(id, { text: "Dr Rao assisted me." }, "tab-a");
  assert.equal(lineIn(answer.json.state, "surgeon_assistants").length, 1);
  assert.equal(answer.json.state.questionsAsked, 2);
  assert.equal((await noteGet(id, "tab-b")).state.questionsAsked, 0, "B's count is B's own");
  // B can press Talk and gets a question of its own (cap is per session too)
  assert.equal((await npPost(id, { action: "ask" }, "tab-b")).json.state.questionsAsked, 1);
});

await check("N13 a simulated public case keeps one fresh note per visitor; the line cap is per session; a recorded case shares one note", async () => {
  // simulated: visitor 1 signs, visitor 2 opens an unsigned note with controls
  assert.equal((await npPost("np-sim", { action: "sign" }, "visitor-1")).status, 200);
  assert.equal((await noteGet("np-sim", "visitor-1")).state.signed, true);
  const second = (await noteGet("np-sim", "visitor-2")).state;
  assert.equal(second.signed, false, "a new visitor does not see another's signed note");
  assert.equal((await npPost("np-sim", { text: "Calot's triangle was dissected." }, "visitor-2")).status, 200, "and can write");
  // recorded: the cap is per session, not per case
  const id = "np-n13";
  const first = await npPost(id, { text: "Specimen sent for histopathology in formalin." }, "writer-0");
  assert.equal(first.status, 200);
  for (let i = 1; i < 200; i += 1) {
    const got = await npPost(id, { text: `Specimen ${i} sent for histopathology in formalin.` }, "writer-0");
    assert.equal(got.status, 200, `line ${i}`);
  }
  assert.equal((await npPost(id, { text: "One more specimen sent for histopathology." }, "writer-0")).status, 413, "writer-0 is at its own cap");
  const fresh = await npPost(id, { text: "Counts are correct and the swabs match." }, "writer-1");
  assert.equal(fresh.status, 200, "a new person on the same case is not at the cap");
  assert.ok(fresh.json.state.lines.length > 1, "and writes into the one shared note");
});

await check("N16 the note is keyed by the pack's case id: two packs that declare one note case keep two notes", async () => {
  assert.equal((await npPost("np-alias-a", { action: "sign" }, "s1")).status, 200);
  assert.equal((await noteGet("np-alias-a", "s1")).state.signed, true);
  const other = (await noteGet("np-alias-b", "s1")).state;
  assert.equal(other.signed, false, "the other pack's note is not signed");
  assert.equal((await npPost("np-alias-b", { text: "Specimen sent for histopathology in formalin." }, "s1")).status, 200);
  assert.equal((await noteGet("np-alias-a", "s1")).state.lines.filter((line) => /histopathology/.test(line.text)).length, 0, "and it wrote nothing into the first");
});

await check("N17 two edits of one sentence: the second, made on a view that no longer matches, is refused (409) and the first stays; the screen reloads", async () => {
  const id = "np-n17";
  const inserted = await npPost(id, { action: "insert", candidateId: "lnp-2" }, "tab-a");
  const line = inserted.json.state.lines.find((entry) => entry.from === "lnp-2");
  const edit = (text, expectedText, sessionId) => npPost(id, { action: "edit", lineId: line.id, text, expectedText }, sessionId);
  assert.equal((await edit("Gallbladder sent in formalin.", line.text, "tab-b")).status, 200);
  const late = await edit("Specimen sent to the lab.", line.text, "tab-a");
  assert.equal(late.status, 409, "the other tab's wording is not overwritten");
  assert.match(late.json.error, /changed by someone else/);
  assert.equal((await npState(id)).lines.find((entry) => entry.id === line.id).text, "Gallbladder sent in formalin.");
  assert.equal((await edit("Specimen sent to the lab.", "Gallbladder sent in formalin.", "tab-a")).status, 200, "an edit made on the current wording goes through");
  assert.equal((await npPost(id, { action: "edit", lineId: line.id, text: "x" }, "tab-a")).status, 400, "an edit with no expected text is refused");
  // the screen
  const ui = "np-n17ui";
  await npPost(ui, { action: "insert", candidateId: "lnp-2" }, "tab-x");
  await surgeon(ui, true);
  await agent().locator("[data-note-slot=specimens] [data-note-edit-open]").first().click();
  const shown = (await noteGet(ui, "tab-x")).state.lines.find((entry) => entry.from === "lnp-2");
  assert.equal((await npPost(ui, { action: "edit", lineId: shown.id, text: "Changed by another tab.", expectedText: shown.text }, "tab-y")).status, 200);
  await agent().locator("[data-note-edit]").fill("My wording.");
  await agent().getByRole("button", { name: "Save" }).click();
  await agent().locator("[role=alert]").waitFor();
  await page.waitForFunction(() => document.body.innerText.includes("Changed by another tab."));
  assert.ok(!(await agent().innerText()).includes("My wording."), "the screen shows the other tab's wording after the refusal");
});

await check("N15 Sign cannot be undone by a concurrent write: with a database-sized pause on every load and save, a sign among 14 commits stays signed and no accepted line is lost", async () => {
  const id = "np-n15";
  const extra = port + 3;
  const base = `http://127.0.0.1:${extra}`;
  const child = spawnServer(extra, { ORBOX_NOTE_STORE_LATENCY_MS: "70" });
  try {
    await waitUp(base);
    const send = (body, sessionId) => fetch(`${base}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId, caseId: id, ...body }) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
    await send({ text: "Specimen 0 sent for histopathology in formalin." }, "warm");
    const jobs = [];
    jobs.push(send({ action: "sign" }, "signer"));
    for (let i = 1; i <= 14; i += 1) jobs.push(new Promise((resolve) => setTimeout(resolve, i * 22)).then(() => send({ text: `Specimen ${i} sent for histopathology in formalin.` }, `writer-${i}`).then((got) => ({ ...got, i }))));
    const results = await Promise.all(jobs);
    assert.equal(results[0].status, 200, "the signature itself is accepted");
    const final = (await (await fetch(`${base}/api/note-agent?caseId=${id}&sessionId=check`)).json()).state;
    assert.equal(final.signed, true, "the signature survived the concurrent writes");
    for (const got of results.slice(1)) {
      assert.ok([200, 409].includes(got.status), `commit ${got.i}: ${got.status}`);
      if (got.status === 200) assert.ok(final.lines.some((line) => line.text.includes(`Specimen ${got.i} `)), `an accepted line ${got.i} is in the note`);
    }
    assert.ok(results.slice(1).some((got) => got.status === 409), "writes made after the signature were refused");
  } finally { await stopServer(child); }
});

await check("N14 notes survive a restart when ORBOX_NOTE_STORE_DIR is set (one 0600 JSON file per recorded case, written whole); without it a restart starts again, as today; a simulated visitor's note is not written", async () => {
  const dir = join(work, "note-store");
  const extra = port + 4;
  const base = `http://127.0.0.1:${extra}`;
  const send = (body, sessionId) => fetch(`${base}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId, ...body }) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  const read = (caseId) => fetch(`${base}/api/note-agent?caseId=${caseId}&sessionId=after`).then((r) => r.json());
  let child = spawnServer(extra, { ORBOX_NOTE_STORE_DIR: dir });
  try {
    await waitUp(base);
    assert.equal((await send({ caseId: "np-n14", action: "insert", candidateId: "lnp-2" }, "before")).status, 200);
    assert.equal((await send({ caseId: "np-n14", action: "sign" }, "before")).status, 200);
    assert.equal((await send({ caseId: "np-sim", action: "sign" }, "visitor-a")).status, 200);
    const files = readdirSync(dir);
    assert.equal(files.length, 1, `one file for the recorded case, none for the simulated visitor (${files.join()})`);
    assert.ok(files[0].endsWith(".json") && files[0].includes("np-n14"));
    assert.equal(statSync(join(dir, files[0])).mode & 0o777, 0o600);
    JSON.parse(readFileSync(join(dir, files[0]), "utf8"));
    await stopServer(child);
    child = spawnServer(extra, { ORBOX_NOTE_STORE_DIR: dir });
    await waitUp(base);
    const after = (await read("np-n14")).state;
    assert.equal(after.signed, true, "the signature is still there after the restart");
    assert.ok(after.lines.some((line) => line.from === "lnp-2"));
    assert.equal((await send({ caseId: "np-n14", text: "More words." }, "after")).status, 409, "and the note is still closed");
    assert.equal((await read("np-sim")).state.signed, false, "a simulated visitor's note starts again");
    assert.ok(!readdirSync(dir).some((name) => name.includes(".tmp")), "no half-written file is left");
    await stopServer(child);
    // without the variable: today's behaviour
    child = spawnServer(extra, {});
    await waitUp(base);
    assert.equal((await send({ caseId: "np-n14b", action: "sign" }, "before")).status, 200);
    await stopServer(child);
    child = spawnServer(extra, {});
    await waitUp(base);
    assert.equal((await read("np-n14b")).state.signed, false, "no store directory: a restart starts the note again");
  } finally { await stopServer(child); }
});

// ---- demo-noteprop addendum 4: N20-N25 (the reviewer's scenarios)
const FILLER_REPLIES = ["Give me two minutes.", "Give me 5 minutes.", "Not now.", "I don't know, ask me later.", "Never mind.", "No, wait.", "Hmm, okay, one more thing.", "Bloody hell, suction please.", "Haan ek minute ruko.", "Not sure, let me check with the team.", "Shit."];
await check("N20 a reply is filed under the asked question only when it answers it: time requests, deferrals, a bare number, exclamations and another section's words are not filed and the question keeps waiting; real answers are (team, drain, blood loss)", async () => {
  // team question
  const team = "np-n20";
  const asked = await npPost(team, { action: "ask" }, "s1");
  assert.equal(asked.json.state.pendingQuestionSlot, "surgeon_assistants");
  let before = asked.json.state;
  for (const reply of [...FILLER_REPLIES, "Closure was done in layers with Vicryl 3-0."]) {
    const got = await npPost(team, { text: reply }, "s1");
    assert.equal(got.status, 200, reply);
    assert.equal(got.json.state.pendingQuestionSlot, "surgeon_assistants", `${reply}: the question keeps waiting`);
    assert.equal(got.json.say, null, `${reply}: no next question`);
    assert.equal(lineIn(got.json.state, "surgeon_assistants").length, 0, `${reply}: not filed under the team question`);
    assert.equal(got.json.state.questionsAsked, before.questionsAsked, reply);
    assert.ok(!got.json.state.lines.some((line) => /minutes|not now|never mind|wait|suction|shit|ask me later/i.test(line.text)), `${reply}: not in the note`);
  }
  const named = await npPost(team, { text: "Dr Mehra and Dr Kulkarni." }, "s1");
  assert.equal(lineIn(named.json.state, "surgeon_assistants").length, 1, "a name is an answer");
  // drain question: a plain yes or no answers it, a stall does not
  const drain = "np-n20b";
  const dAsked = await npPost(drain, { action: "ask" }, "s1");
  assert.equal(dAsked.json.state.pendingQuestionSlot, "drains", JSON.stringify(dAsked.json.state.pendingQuestionSlot));
  for (const reply of ["No, wait.", "Give me 5 minutes.", "Two."]) {
    const got = await npPost(drain, { text: reply }, "s1");
    assert.equal(got.json.state.pendingQuestionSlot, "drains", reply);
    assert.equal(lineIn(got.json.state, "drains").length, 0, reply);
  }
  const yes = await npPost(drain, { text: "Yes." }, "s1");
  assert.equal(lineIn(yes.json.state, "drains").length, 1, "a plain yes to a yes/no question is its answer (it was dropped as filler)");
  // blood loss: a bare number is not, a number with a unit is
  const blood = "np-n20c";
  const bAsked = await npPost(blood, { action: "ask" }, "s1");
  assert.equal(bAsked.json.state.pendingQuestionSlot, "blood_loss");
  for (const reply of ["Two.", "Give me 5 minutes.", "Not now."]) {
    const got = await npPost(blood, { text: reply }, "s1");
    assert.equal(got.json.state.pendingQuestionSlot, "blood_loss", reply);
    assert.equal(lineIn(got.json.state, "blood_loss").length, 0, reply);
  }
  const loss = await npPost(blood, { text: "About 200 mL." }, "s1");
  assert.equal(lineIn(loss.json.state, "blood_loss").length, 1);
});

await check("N20 the classifier is pluggable by env: NOTE_ANSWER_CLASSIFIER=model with no model route falls back to the rules and still files nothing for a stall", async () => {
  const extra = port + 5;
  const base = `http://127.0.0.1:${extra}`;
  const send = (body, sessionId) => fetch(`${base}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId, ...body }) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  const child = spawnServer(extra, { NOTE_ANSWER_CLASSIFIER: "model", NOTE_ANSWER_MODEL_OFF: "1" });
  try {
    await waitUp(base);
    const asked = await send({ caseId: "np-n20d", action: "ask" }, "pl-1");
    assert.equal(asked.json.state.pendingQuestionSlot, "surgeon_assistants");
    for (const reply of ["Give me two minutes.", "Never mind."]) assert.equal(lineIn((await send({ caseId: "np-n20d", text: reply }, "pl-1")).json.state, "surgeon_assistants").length, 0, reply);
    assert.equal(lineIn((await send({ caseId: "np-n20d", text: "Dr Mehra and Dr Kulkarni." }, "pl-1")).json.state, "surgeon_assistants").length, 1);
  } finally { await stopServer(child); }
});

const storeFile = (dir, name) => readdirSync(dir).find((file) => file.includes(name) && file.endsWith(".json"));
await check("N21 a note file that exists but cannot be read or parsed is a failure, never an empty note: the request fails in plain words, nothing is overwritten, the bad file is kept aside with a time, and the note stays closed until an operator restores the file or removes the marker", async () => {
  const dir = join(work, "note-store-n21");
  const extra = port + 5;
  const base = `http://127.0.0.1:${extra}`;
  const send = (body, sessionId = "w") => fetch(`${base}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId, ...body }) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  const read = (caseId) => fetch(`${base}/api/note-agent?caseId=${caseId}&sessionId=r`).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  let child = spawnServer(extra, { ORBOX_NOTE_STORE_DIR: dir });
  try {
    await waitUp(base);
    assert.equal((await send({ caseId: "np-n21", action: "insert", candidateId: "lnp-2" })).status, 200);
    assert.equal((await send({ caseId: "np-n21", action: "sign" })).status, 200);
    const file = join(dir, storeFile(dir, "np-n21"));
    const good = readFileSync(file);
    await stopServer(child);
    // truncated file, then a restart
    writeFileSync(file, good.subarray(0, 200));
    child = spawnServer(extra, { ORBOX_NOTE_STORE_DIR: dir });
    await waitUp(base);
    const got = await read("np-n21");
    assert.equal(got.status, 500, "a damaged saved note is not shown as an empty one");
    assert.match(got.json.error, /could not be opened/i);
    assert.ok(!/ENOENT|JSON|Unexpected|\.json|\/home|errno/.test(got.json.error), "plain words, no codes or paths");
    const write = await send({ caseId: "np-n21", text: "More words." });
    assert.equal(write.status, 500);
    const sign = await send({ caseId: "np-n21", action: "sign" });
    assert.equal(sign.status, 500, "nothing can reopen or rewrite it");
    const names = readdirSync(dir);
    assert.ok(names.some((name) => /\.bad-\d{4}-\d{2}-\d{2}T/.test(name)), `the bad file is kept aside with a time (${names.join()})`);
    assert.ok(!names.some((name) => name.endsWith(".json")), "no new note file was written in its place");
    assert.equal(readFileSync(join(dir, names.find((name) => /\.bad-/.test(name)))).length, 200, "the bad file is kept as it was");
    assert.equal((await send({ caseId: "np-n21", text: "More words." })).status, 500, "still closed on the next request");
    // restored by an operator: the signed note is back and closed to edits as before
    writeFileSync(file, good, { mode: 0o600 });
    const back = await read("np-n21");
    assert.equal(back.status, 200);
    assert.equal(back.json.state.signed, true);
    assert.equal((await send({ caseId: "np-n21", text: "More words." })).status, 409);
    // a second case: unreadable (mode 000), no restart; then the operator removes the marker and the file
    assert.equal((await send({ caseId: "np-n21b", action: "insert", candidateId: "lnp-2" })).status, 200);
    assert.equal((await send({ caseId: "np-n21b", action: "sign" })).status, 200);
    const fileB = join(dir, storeFile(dir, "np-n21b"));
    chmodSync(fileB, 0o000);
    const unreadable = await read("np-n21b");
    if (process.getuid?.() !== 0) {
      assert.equal(unreadable.status, 500, "an unreadable file is not an empty note");
      assert.equal((await send({ caseId: "np-n21b", text: "More words." })).status, 500);
      const markers = readdirSync(dir).filter((name) => name.includes("np-n21b") && name.endsWith(".closed"));
      assert.equal(markers.length, 1, "a marker keeps the note closed");
      rmSync(join(dir, markers[0]));
      assert.equal((await read("np-n21b")).status, 200, "the operator removed the marker: the note starts again");
    }
  } finally { await stopServer(child); }
});

await check("N25 a store directory that already exists is set to 0700 at start, and temporary files older than a minute are removed (a fresh one stays)", async () => {
  const dir = join(work, "note-store-n25");
  mkdirSync(dir, { mode: 0o755 });
  chmodSync(dir, 0o755);
  const stale = join(dir, "old-0000000000.json.1.1.tmp");
  const fresh = join(dir, "new-0000000000.json.2.2.tmp");
  writeFileSync(stale, "{}");
  writeFileSync(fresh, "{}");
  const old = new Date(Date.now() - 5 * 60_000);
  utimesSync(stale, old, old);
  const extra = port + 5;
  const base = `http://127.0.0.1:${extra}`;
  const child = spawnServer(extra, { ORBOX_NOTE_STORE_DIR: dir });
  try {
    await waitUp(base);
    assert.equal((await fetch(`${base}/api/note-agent?caseId=np-n25&sessionId=r`)).status, 200);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.ok(!existsSync(stale), "the stale temporary file is removed");
    assert.ok(existsSync(fresh), "a recent one is left alone");
  } finally { await stopServer(child); }
});

await check("N24 a recorded case with no seed offers what was said in the room under the sheet's element (a blood loss under Blood loss); the header EBL shows the said value with its source mark, or nothing", async () => {
  const proposals = await npPost("np-n24", { action: "insert", candidateId: "vsv-900" });
  assert.equal(proposals.status, 200, JSON.stringify(proposals.json));
  const line = lineIn(proposals.json.state, "blood_loss");
  assert.equal(line.length, 1);
  assert.equal(line[0].source, "heard");
  assert.match(line[0].text, /1\.2 liters/);
  await page.setViewportSize({ width: 1440, height: 900 });
  await surgeon("np-n24b");
  const none = await page.locator("main").first().innerText();
  assert.ok(!/\bEBL\b/.test(none), "nothing said, nothing shown for EBL");
  await surgeon("np-n24");
  const header = (await page.locator("main").first().innerText()).replace(/\s+/g, " ");
  assert.match(header, /EBL 1200 mL/i, "r27: a Blood loss line saved in the note (from a heard proposal, with a quantity) is the note's value");
  assert.equal(await page.locator("[data-metric=EBL] [data-source-mark=ot_note]").first().isVisible(), true);
});

// ---- waves: contract 1.5 routes and the monitor strip (FIXTURE pack: synthetic, 3 minutes; ecg_v has no minute 1, co2 no minute 2, abp is missing 20-25 s)
const WF = "wave-fixture";
const WDIR = join(priv, WF, "tracks/waves");
const waveGet = (path) => fetch(`${url}/api/cases/${path}`).then(async (r) => ({ status: r.status, type: r.headers.get("content-type"), cache: r.headers.get("cache-control"), bytes: Buffer.from(await r.arrayBuffer()) }));
await check("WV1 index and chunk routes serve the contract: index.json, little-endian int16 chunks of rate*60 samples, octet-stream, cacheable; an absent minute is 404", async () => {
  const index = await waveGet(`${WF}/waves/index`);
  assert.equal(index.status, 200);
  const body = JSON.parse(index.bytes.toString("utf8"));
  assert.equal(body.contract, "1.5");
  assert.equal(body.channels.length, 11);
  for (const channel of body.channels) {
    const got = await waveGet(`${WF}/waves/${channel.id}/00000`);
    assert.equal(got.status, 200, channel.id);
    assert.match(got.type, /application\/octet-stream/);
    assert.match(got.cache, /max-age=\d+/);
    assert.equal(got.bytes.length, channel.rate_hz * 60 * 2, channel.id);
    assert.ok(got.bytes.equals(readFileSync(join(WDIR, channel.id, "00000.bin"))), `${channel.id} bytes equal the file`);
  }
  for (const miss of ["ecg_v/00001", "co2/00002", "ecg_ii/00099", "nope/00000"]) assert.equal((await waveGet(`${WF}/waves/${miss}`)).status, 404, miss);
  assert.equal((await waveGet(`plain/waves/index`)).status, 404, "a pack without waves has no index");
  assert.equal((await waveGet(`sim-lap-chole/waves/index`)).status, 404);
});
await check("WV2 wave routes are path safe: odd ids, channel and chunk names, traversal, and links out of the pack are refused", async () => {
  const bad = [
    `${WF}/waves/..%2f..%2fmanifest/00000`, `${WF}/waves/ecg_ii/..%2f..%2f..%2fmanifest`, `${WF}/waves/ecg_ii/00000.bin`, `${WF}/waves/ecg_ii/0`,
    `${WF}/waves/ecg_ii/000000`, `${WF}/waves/ecg_ii/-0001`, `${WF}/waves/ECG_II/00000`, `${WF}/waves/ecg_ii%00/00000`, `${WF}/waves/%2e%2e/00000`, `${WF}/waves/ecg_ii/%2e%2e`,
    `..%2f${WF}/waves/index`, `${WF}%2f..%2fplain/waves/index`, `%2e%2e/waves/index`, `${WF}%00/waves/index`, `wave-evil/waves/pleth/00000`, `wave-evil2/waves/index`, `wave-evil2/waves/ecg_ii/00000`,
  ];
  for (const path of bad) assert.equal((await waveGet(path)).status, 404, path);
  assert.equal((await waveGet(`wave-evil/waves/ecg_ii/00000`)).status, 200, "a sibling channel of the linked file still serves");
});

const rowsOf = async (p = page) => p.evaluate(() => JSON.parse(document.querySelector("[data-wave-box]")?.dataset.waveRows ?? "null"));
const endOf = async (p = page) => p.evaluate(() => Number(document.querySelector("[data-wave-box]")?.dataset.waveEnd));
const caseSeek = async (ms, p = page) => {
  await p.locator('input[aria-label="Case time"]').first().evaluate((el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, ms);
  await p.waitForFunction((v) => Number(document.querySelector("[data-wave-box]")?.dataset.waveEnd) === v, ms, { timeout: 5000 });
};
const settled = async (p = page) => { await p.waitForTimeout(500); };
const wavePage = async (role = "Surgeon", p = page) => {
  await p.goto(url, { waitUntil: "load" }); await p.waitForTimeout(900);
  await p.selectOption("#case-select", WF);
  await p.getByRole("button", { name: role, exact: true }).click();
  await p.waitForSelector("[data-wave-box]", { timeout: 8000 });
};
const DEFAULT_ROWS = ["ecg_ii", "ecg_v", "pleth", "abp", "co2", "resp"];
const ALL_LEADS = ["ecg_ii", "ecg_i", "ecg_iii", "ecg_avr", "ecg_avl", "ecg_avf", "ecg_v", "pleth", "abp", "co2", "resp"];

await check("WV3 the strip is in the player of all three views when the pack has waves, and in none when it has not", async () => {
  for (const role of ["Surgeon", "PACU", "Night"]) {
    await wavePage(role);
    assert.equal(await page.locator("[data-wave-strip]").count(), 1, `${role} with waves`);
    assert.equal(await page.locator("[data-player] [data-wave-strip]").count(), 1, `${role} inside the player`);
  }
  for (const id of ["role-fixture", "sim-lap-chole"]) {
    for (const role of ["Surgeon", "PACU", "Night"]) {
      await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
      if (id !== "sim-lap-chole") await page.selectOption("#case-select", id);
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForTimeout(600);
      assert.equal(await page.locator("[data-wave-strip]").count(), 0, `${id}/${role} without waves`);
    }
  }
});
await check("WV4 default rows are II, V, pleth, arterial, CO2, respiration; the leads control opens I, III, aVR, aVL, aVF in order; no status words", async () => {
  await wavePage();
  await caseSeek(100000);
  await settled();
  assert.deepEqual((await rowsOf()).map((r) => r.id), DEFAULT_ROWS);
  await page.locator("[data-wave-leads]").click();
  await page.waitForTimeout(300);
  assert.deepEqual((await rowsOf()).map((r) => r.id), ALL_LEADS);
  const text = (await page.locator("[data-wave-strip]").innerText()).replace(/\s+/g, " ");
  assert.ok(!/loading|missing|no data|error|unavailable|not in|fixture|simulated|real/i.test(text), text);
  await page.locator("[data-wave-leads]").click();
});
await check("WV5 the strip follows the cursor: a seek, a transcript or event or alarm mark, and the window options (5, 10, 30 s) move it; gain is 10 mm/mV on a 1 mV mark", async () => {
  await wavePage();
  for (const ms of [30000, 100000, 150000]) { await caseSeek(ms); await settled(); assert.equal(await endOf(), ms); }
  for (const s of [5, 10, 30]) {
    await page.locator(`[data-wave-window-option="${s}"]`).click();
    await page.waitForFunction((v) => document.querySelector("[data-wave-box]").dataset.waveWindow === String(v), s);
    const [ii] = await rowsOf();
    assert.equal(ii.n, s * 250, `${s} s of lead II at 250 Hz`);
  }
  await page.locator('[data-wave-window-option="10"]').click();
  // A mark in a lane (alarm, event or speech) seeks the case clock; the strip lands on the same time.
  const marks = page.locator("[data-lane] button");
  assert.ok(await marks.count() > 0, "the fixture has marks");
  for (const nth of [0, Math.floor((await marks.count()) / 2)]) {
    await marks.nth(nth).evaluate((el) => el.click());
    await page.waitForTimeout(400);
    const clock = Number(await page.locator('input[aria-label="Case time"]').first().inputValue());
    assert.ok(Math.abs((await endOf()) - clock) <= 1000, `mark ${nth}: strip ${await endOf()} clock ${clock}`);
  }
  // 10 mm/mV: the 1 mV calibration pulse is 30 px tall and the trace of 1 mV is 30 px: read the pulse from the canvas.
  await caseSeek(100000);
  await settled();
  const rise = await page.evaluate(() => {
    const canvas = document.querySelector("[data-wave-strip] canvas");
    const dpr = canvas.width / canvas.getBoundingClientRect().width;
    const ctx = canvas.getContext("2d");
    const x = Math.round((52 + 5) * dpr) + (dpr > 1 ? 1 : 0);
    const col = ctx.getImageData(x, 0, 1, Math.round(64 * dpr)).data;
    let top = -1, bottom = -1;
    for (let y = 0; y < 64 * dpr; y += 1) { if (col[y * 4] > 80 && col[y * 4 + 1] > 80 && col[y * 4 + 2] > 80) { if (top < 0) top = y; bottom = y; } }
    return (bottom - top) / dpr;
  });
  const gain = (await rowsOf())[0].gain;
  assert.ok(Math.abs(rise - gain * 3) <= 2, `1 mV mark is ${rise} px, want ${gain * 3} (${gain} mm/mV at 3 px/mm; lead II of the fixture goes to 5 mm/mV for its 1.2 mV R wave)`);
});
await check("WV6 a missing sample breaks the line (no interpolation, no zero line); a missing minute is an empty row; present rows are drawn", async () => {
  await wavePage();
  await page.locator('[data-wave-window-option="10"]').click();
  await caseSeek(25000); // window 15-25 s: arterial missing from 20 s
  await settled();
  const geometry = async (rowIndex) => page.evaluate((i) => {
    const heights = { ecg: 64, pleth: 36, abp: 52, co2: 40, resp: 32 };
    const rows = JSON.parse(document.querySelector("[data-wave-box]").dataset.waveRows);
    const groups = { ecg_ii: "ecg", ecg_v: "ecg", pleth: "pleth", abp: "abp", co2: "co2", resp: "resp" };
    let top = 0;
    for (let k = 0; k < i; k += 1) top += heights[groups[rows[k].id]];
    return { top, h: heights[groups[rows[i].id]], w: document.querySelector("[data-wave-box]").clientWidth };
  }, rowIndex);
  const paint = async (rowIndex, fromS, toS, endS, colour) => {
    const g = await geometry(rowIndex);
    return page.evaluate(({ g, fromS, toS, endS, colour }) => {
      const canvas = document.querySelector("[data-wave-strip] canvas");
      const dpr = canvas.width / canvas.getBoundingClientRect().width;
      const ctx = canvas.getContext("2d");
      const plotW = g.w - 52 - 36;
      const xa = Math.round((52 + ((fromS - (endS - 10)) / 10) * plotW) * dpr);
      const xb = Math.round((52 + ((toS - (endS - 10)) / 10) * plotW) * dpr);
      const data = ctx.getImageData(xa, Math.round(g.top * dpr), Math.max(1, xb - xa), Math.round(g.h * dpr)).data;
      let hits = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [r, gg, b] = [data[i], data[i + 1], data[i + 2]];
        const ok = colour === "red" ? r > 180 && gg < 140 && b < 140 : colour === "green" ? gg > 150 && r < 140 : false;
        if (ok) hits += 1;
      }
      return hits;
    }, { g, fromS, toS, endS, colour });
  };
  assert.ok(await paint(3, 15.5, 19.5, 25, "red") > 20, "arterial before the gap is drawn");
  assert.equal(await paint(3, 20.3, 24.8, 25, "red"), 0, "no arterial pixels inside the 20-25 s gap");
  assert.ok(await paint(0, 15.5, 24.5, 25, "green") > 100, "lead II is drawn across the same span");
  await caseSeek(80000); // window 70-80 s: ecg_v has no minute 1 file
  await settled();
  const rows = await rowsOf();
  const v = rows.find((r) => r.id === "ecg_v");
  assert.equal(v.present, false);
  assert.equal(await paint(1, 70.2, 79.8, 80, "green"), 0, "an empty row has no trace");
  assert.ok(rows.find((r) => r.id === "ecg_ii").present);
  assert.ok(await paint(0, 70.2, 79.8, 80, "green") > 100);
});
await check("WV7 fetches only the minute chunks the window needs, prefetches the next minute while playing, and cancels stale requests", async () => {
  const seen = [];
  const onReq = (r) => { const m = /\/waves\/([a-z_0-9]+)\/(\d{5})$/.exec(r.url()); if (m) seen.push(`${m[1]}/${m[2]}`); };
  await wavePage();
  page.on("request", onReq);
  await caseSeek(100000); // 90-100 s: minute 1 only
  await settled();
  const minutes = [...new Set(seen.map((x) => x.split("/")[1]))];
  assert.ok(minutes.every((m) => m === "00001"), `paused at 100 s fetches minute 1 only, got ${minutes}`);
  assert.ok(seen.length <= 6, `at most one chunk per default row, got ${seen.length}`);
  seen.length = 0;
  await caseSeek(100000); await settled();
  assert.equal(seen.length, 0, "cached chunks are not fetched again");
  await caseSeek(63000); // 53-63 s: minutes 0 and 1
  await settled();
  assert.deepEqual([...new Set(seen.map((x) => x.split("/")[1]))].sort(), ["00000"], "minute 1 is cached, minute 0 is new");
  seen.length = 0;
  await caseSeek(115000); // 105-115 s, minute 1 cached; playing prefetches minute 2
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  assert.ok(seen.some((x) => x.endsWith("/00002")), `minute 2 prefetched while playing: ${seen}`);
  page.off("request", onReq);
  // Stale requests: hold chunk answers, seek away, the held ones are aborted.
  const held = [];
  await page.route("**/waves/*/*", async (route) => { held.push(route.request().url()); await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => undefined); });
  const failed = [];
  const onFail = (r) => { if (/\/waves\//.test(r.url()) && /ABORTED/.test(r.failure()?.errorText ?? "")) failed.push(r.url()); };
  page.on("requestfailed", onFail);
  await wavePage();
  await caseSeek(5000); // minute 0 cached? the page is new, so these are fetched and held
  await page.waitForTimeout(200);
  await caseSeek(130000); // minute 2: the held minute-0 requests are stale
  await page.waitForTimeout(600);
  page.off("requestfailed", onFail);
  await page.unroute("**/waves/*/*");
  assert.ok(failed.some((u) => /\/00000$/.test(u)), `stale minute-0 requests aborted, aborted: ${failed.length}`);
});
await check("WV8 playing sweeps in step with the case clock; paused it holds the window ending at the cursor", async () => {
  await wavePage();
  await caseSeek(20000);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(1500);
  const a = await page.evaluate(() => ({ end: Number(document.querySelector("[data-wave-box]").dataset.waveEnd), clock: Number(document.querySelector('input[aria-label="Case time"]').value) * 1 }));
  await page.waitForTimeout(1000);
  const b = await page.evaluate(() => ({ end: Number(document.querySelector("[data-wave-box]").dataset.waveEnd), clock: Number(document.querySelector('input[aria-label="Case time"]').value) * 1 }));
  assert.ok(b.end - a.end > 700 && b.end - a.end < 1500, `strip advanced ${b.end - a.end} ms in 1 s`);
  assert.ok(Math.abs(b.end - b.clock) <= 1100, `strip ${b.end} clock ${b.clock}`);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.waitForTimeout(300);
  const c = await endOf();
  await page.waitForTimeout(600);
  assert.equal(await endOf(), c, "paused: the window does not move");
});
await check("WV9 no sideways scroll at 1440 and 390 in all three views; at 390 the strip scrolls inside its own box", async () => {
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const ctx = await browser.newContext({ viewport: size });
    const p = await ctx.newPage();
    for (const role of ["Surgeon", "PACU", "Night"]) {
      await p.goto(url, { waitUntil: "load" }); await p.waitForTimeout(900);
      await p.selectOption("#case-select", WF);
      await p.getByRole("button", { name: role, exact: true }).click();
      await p.waitForTimeout(400);
      if (size.width < 500) { const open = p.getByRole("button", { name: /Open case film/ }); if (await open.count() && await open.first().isVisible()) await open.first().click(); }
      await p.waitForSelector("[data-wave-box]", { timeout: 8000 });
      await p.locator("[data-wave-leads]").click();
      await p.waitForTimeout(400);
      const m = await p.evaluate(() => { const b = document.querySelector("[data-wave-box]"); return { page: document.documentElement.scrollWidth, boxW: b.scrollWidth, boxC: b.clientWidth, boxH: b.scrollHeight, boxCH: b.clientHeight }; });
      assert.equal(m.page, size.width, `${size.width}/${role} page scrollWidth ${m.page}`);
      assert.ok(m.boxW <= m.boxC, `${size.width}/${role} strip is wider than its box`);
      if (size.width < 500) assert.ok(m.boxH > m.boxCH, "390: the full stack scrolls vertically inside the strip");
    }
    await ctx.close();
  }
});
await check("WV10 drawn window equals the file: at 6 cursor times the first and last sample values and the sample count match the decoded chunks (every wave pack found)", async () => {
  const targets = [{ id: WF, dir: join(priv, WF) }, ...realPacks.filter((item) => existsSync(join(priv, item.id, "tracks/waves/index.json"))).map((item) => ({ id: item.id, dir: join(priv, item.id) }))];
  for (const target of targets) {
    const index = JSON.parse(readFileSync(join(target.dir, "tracks/waves/index.json"), "utf8"));
    const lead = index.channels.find((c) => c.id === "ecg_ii") ?? index.channels[0];
    const lo = lead.t0_rel_ms + 15000, hi = lead.t1_rel_ms - 1000;
    const times = [0.05, 0.2, 0.4, 0.6, 0.8, 0.95].map((f) => Math.round((lo + f * (hi - lo)) / 1000) * 1000);
    await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
    if (target.id !== "sim-lap-chole") await page.selectOption("#case-select", target.id);
    await page.getByRole("button", { name: "Surgeon", exact: true }).click();
    await page.waitForSelector("[data-wave-box]", { timeout: 10000 });
    await page.locator("[data-wave-leads]").click().catch(() => undefined);
    const seconds = 10;
    for (const ms of times) {
      await caseSeek(ms);
      await page.waitForFunction(() => { const rows = JSON.parse(document.querySelector("[data-wave-box]").dataset.waveRows); return rows.some((r) => r.present); }, null, { timeout: 8000 }).catch(() => undefined);
      await settled();
      const drawn = await rowsOf();
      for (const row of drawn) {
        const ch = index.channels.find((c) => c.id === row.id);
        const per = Math.round(ch.rate_hz * index.chunk_s);
        const kEnd = Math.floor((ms * ch.rate_hz) / 1000 + 1e-9);
        const kStart = Math.floor(((ms - seconds * 1000) * ch.rate_hz) / 1000 + 1e-9) + 1;
        let n = 0, first = null, last = null;
        for (let k = kStart; k <= kEnd; k += 1) {
          const m = Math.floor(k / per);
          const file = join(target.dir, "tracks/waves", ch.id, `${String(m).padStart(5, "0")}.bin`);
          if (!existsSync(file)) continue;
          const buf = readFileSync(file);
          const at = k - m * per;
          if (at * 2 + 2 > buf.length) continue;
          const raw = buf.readInt16LE(at * 2);
          n += 1; if (first === null) first = raw; last = raw;
        }
        assert.deepEqual({ n: row.n, first: row.first, last: row.last }, { n, first, last }, `${target.id} ${row.id} at ${ms}`);
      }
    }
  }
});
await check("WV11 render cost: seven ECG leads plus the other rows draw in well under a frame at the pack's sample rate (frame time printed)", async () => {
  const targets = [{ id: WF }, ...realPacks.filter((item) => existsSync(join(priv, item.id, "tracks/waves/index.json"))).map((item) => ({ id: item.id }))];
  // The same page without a strip (a pack with no waves) is the baseline for the whole-page frame time.
  await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
  await page.selectOption("#case-select", "role-fixture");
  await page.getByRole("button", { name: "Surgeon", exact: true }).click();
  await page.getByRole("button", { name: "Play", exact: true }).first().click();
  await page.waitForTimeout(500);
  const base = await page.evaluate(() => new Promise((resolve) => { const f = []; let last = performance.now(); const tick = (now) => { f.push(now - last); last = now; if (f.length < 180) requestAnimationFrame(tick); else { f.shift(); f.sort((a, b) => a - b); resolve({ mean: f.reduce((s, x) => s + x, 0) / f.length, p95: f[Math.floor(f.length * 0.95)] }); } }; requestAnimationFrame(tick); }));
  console.log(`  baseline page without a strip, playing: rAF frame mean ${base.mean.toFixed(1)} ms p95 ${base.p95.toFixed(1)} ms`);
  for (const target of targets) {
    await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
    await page.selectOption("#case-select", target.id);
    await page.getByRole("button", { name: "Surgeon", exact: true }).click();
    await page.waitForSelector("[data-wave-box]", { timeout: 10000 });
    await page.locator("[data-wave-leads]").click();
    const index = JSON.parse(readFileSync(join(priv, target.id, "tracks/waves/index.json"), "utf8"));
    const lead = index.channels.find((c) => c.id === "ecg_ii") ?? index.channels[0];
    await caseSeek(Math.round((lead.t0_rel_ms + 90000) / 1000) * 1000);
    await page.locator('[data-wave-window-option="30"]').click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await page.waitForTimeout(500);
    const stats = await page.evaluate(() => new Promise((resolve) => {
      const box = document.querySelector("[data-wave-box]");
      box.__drawMs.length = 0;
      const frames = []; let last = performance.now(); let n = 0;
      const tick = (now) => { frames.push(now - last); last = now; n += 1; if (n < 180) requestAnimationFrame(tick); else {
        const sort = (a) => [...a].sort((x, y) => x - y);
        const d = sort(box.__drawMs), f = sort(frames.slice(1));
        resolve({ drawMean: d.reduce((s, x) => s + x, 0) / d.length, drawP95: d[Math.floor(d.length * 0.95)], frameMean: f.reduce((s, x) => s + x, 0) / f.length, frameP95: f[Math.floor(f.length * 0.95)], rows: JSON.parse(box.dataset.waveRows).length, draws: d.length });
      } };
      requestAnimationFrame(tick);
    }));
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    console.log(`  frame time ${target.id}: 30 s window, ${stats.rows} rows, ${stats.draws} draws: draw mean ${stats.drawMean.toFixed(2)} ms p95 ${stats.drawP95.toFixed(2)} ms; rAF frame mean ${stats.frameMean.toFixed(1)} ms p95 ${stats.frameP95.toFixed(1)} ms`);
    assert.ok(stats.drawP95 < 12, `draw p95 ${stats.drawP95} ms`);
  }
});

await check("WV12 a venous pressure row stands after the arterial row in the opened view, only while the window touches its span (packs that have it); the default rows never hold it", async () => {
  for (const item of realPacks.filter((i) => existsSync(join(priv, i.id, "tracks/waves/index.json")))) {
    const cvp = (await (await fetch(`${url}/api/cases/${item.id}/waves/index`)).json()).channels.find((c) => c.id === "cvp");
    if (!cvp) continue;
    await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
    await page.selectOption("#case-select", item.id);
    await page.getByRole("button", { name: "Surgeon", exact: true }).click();
    await page.waitForSelector("[data-wave-box]", { timeout: 10000 });
    await caseSeek(Math.round((cvp.t0_rel_ms + 30000) / 1000) * 1000); await settled();
    assert.ok(!(await rowsOf()).some((r) => r.id === "cvp"), `${item.id}: the default rows hold no cvp row`);
    await page.locator("[data-wave-leads]").click(); await page.waitForTimeout(400);
    const inside = (await rowsOf()).map((r) => r.id);
    assert.equal(inside[inside.indexOf("abp") + 1], "cvp", `${item.id}: ${inside}`);
    const duration = await page.locator('input[aria-label="Case time"]').first().evaluate((el) => Number(el.max));
    if (cvp.t1_rel_ms + 60000 <= duration) { await caseSeek(Math.round((cvp.t1_rel_ms + 60000) / 1000) * 1000); await settled(); assert.ok(!(await rowsOf()).some((r) => r.id === "cvp"), "no cvp row outside its data"); }
  }
});

// ---- viewer-rc-2
const waveTargets = () => [{ id: WF }, ...realPacks.filter((item) => existsSync(join(priv, item.id, "tracks/waves/index.json"))).map((item) => ({ id: item.id }))];
const openWaves = async (id, role = "Surgeon", leads = true) => {
  await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(900);
  await page.selectOption("#case-select", id);
  await page.getByRole("button", { name: role, exact: true }).click();
  await page.waitForSelector("[data-wave-box]", { timeout: 10000 });
  if (leads) { await page.locator("[data-wave-leads]").click(); await page.waitForTimeout(300); }
};
/** For each ECG row: does the drawn trace touch the first or last pixel line of its row (a clipped wave), and how many trace pixels does the row have. */
const ecgEdges = (p = page) => p.evaluate(() => {
  const box = document.querySelector("[data-wave-box]");
  const canvas = box.querySelector("canvas");
  const rows = JSON.parse(box.dataset.waveRows);
  const k = canvas.width / canvas.getBoundingClientRect().width;
  const ctx = canvas.getContext("2d");
  const HEIGHT = { ecg: 64, pleth: 36, abp: 52, co2: 40, resp: 32, other: 36 };
  let top = 0;
  const out = [];
  for (const row of rows) {
    const rh = row.id.startsWith("ecg") ? HEIGHT.ecg : row.id === "pleth" ? HEIGHT.pleth : row.id === "abp" ? HEIGHT.abp : row.id === "co2" ? HEIGHT.co2 : HEIGHT.other;
    if (row.id.startsWith("ecg")) {
      const x0 = Math.round((52 + 4) * k), w = Math.round((canvas.getBoundingClientRect().width - 52 - 36 - 8) * k);
      const data = ctx.getImageData(x0, Math.round(top * k), w, Math.round(rh * k)).data;
      const H = Math.round(rh * k);
      const green = (x, y) => { const i = (y * w + x) * 4; return data[i + 1] > 150 && data[i] < 160 && data[i + 2] < 200; };
      let touchTop = 0, touchBottom = 0, any = 0;
      for (let x = 0; x < w; x += 1) { for (let y = 0; y < H; y += 1) if (green(x, y)) { any += 1; if (y <= Math.floor(1.5 * k)) touchTop += 1; if (y >= H - Math.ceil(2 * k)) touchBottom += 1; } }
      out.push({ id: row.id, gain: row.gain, any, edge: touchTop + touchBottom });
    }
    top += rh;
  }
  return out;
});
await check("EG1 R3 ECG rows do not clip: each row scales to its data (10, then 5, then 2.5 mm/mV), the gain is shown with the lead and the 1 mV mark follows it; checked on every wave pack at five times, all leads", async () => {
  let scaled = 0;
  for (const target of waveTargets()) {
    await openWaves(target.id);
    const index = await page.evaluate((id) => fetch(`/api/cases/${id}/waves/index`).then((r) => r.json()), target.id);
    const lead = index.channels.find((c) => c.id === "ecg_ii") ?? index.channels[0];
    const span = lead.t1_rel_ms - lead.t0_rel_ms;
    for (const f of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      await caseSeek(Math.round((lead.t0_rel_ms + span * f) / 1000) * 1000); await settled();
      for (const r of await ecgEdges()) {
        assert.ok([10, 5, 2.5, 1.25].includes(r.gain), `${target.id} ${r.id}: gain ${r.gain}`);
        if (r.gain < 10) scaled += 1;
        assert.ok(r.any === 0 || r.edge === 0, `${target.id} ${r.id} at ${f}: ${r.edge} trace pixels on the row edge at ${r.gain} mm/mV`);
      }
    }
  }
  assert.ok(scaled > 0, "some row needed a smaller gain (the fixture lead II has a 1.2 mV R wave)");
});
await check("EG4 R15 the 1 mV mark sits in a gutter left of the plot: no trace pixel is ever drawn there, on every wave pack at five times, all ECG rows", async () => {
  let marks = 0;
  for (const target of waveTargets()) {
    await openWaves(target.id);
    const index = await page.evaluate((id) => fetch(`/api/cases/${id}/waves/index`).then((r) => r.json()), target.id);
    const lead = index.channels.find((c) => c.id === "ecg_ii") ?? index.channels[0];
    const span = lead.t1_rel_ms - lead.t0_rel_ms;
    for (const f of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      await caseSeek(Math.round((lead.t0_rel_ms + span * f) / 1000) * 1000); await settled();
      const found = await page.evaluate(() => {
        const box = document.querySelector("[data-wave-box]"); const canvas = box.querySelector("canvas");
        const k = canvas.width / canvas.getBoundingClientRect().width; const ctx = canvas.getContext("2d");
        const rows = JSON.parse(box.dataset.waveRows); const out = []; let top = 0;
        const HEIGHT = { ecg: 64, pleth: 36, abp: 52, co2: 40 };
        for (const row of rows) {
          const rh = row.id.startsWith("ecg") ? 64 : HEIGHT[row.id] ?? 36;
          if (row.id.startsWith("ecg")) {
            // the gutter: from the label column (52 px) for 28 px; trace green must not appear, the white mark must
            const data = ctx.getImageData(Math.round(52 * k), Math.round(top * k), Math.round(28 * k), Math.round(rh * k)).data;
            let trace = 0, mark = 0;
            for (let i = 0; i < data.length; i += 4) { if (data[i + 1] > 150 && data[i] < 120) trace += 1; if (data[i] > 120 && data[i + 1] > 120 && data[i + 2] > 120) mark += 1; }
            out.push({ id: row.id, trace, mark });
          }
          top += rh;
        }
        return out;
      });
      for (const r of found) { assert.equal(r.trace, 0, `${target.id} ${r.id} at ${f}: ${r.trace} trace pixels in the mark gutter`); if (r.mark > 0) marks += 1; }
    }
  }
  assert.ok(marks > 0, "the mark is drawn");
});
await check("EG2 R3 the gain is drawn beside the lead label and the 1 mV calibration mark has the height of the gain (30, 15, 7.5 px)", async () => {
  await openWaves(WF);
  await caseSeek(30000); await settled();
  const rows = await rowsOf();
  const ii = rows.find((r) => r.id === "ecg_ii"), iii = rows.find((r) => r.id === "ecg_iii");
  assert.ok(ii.gain < 10, `lead II gain ${ii.gain}`);
  // the mark: white pixels in the first 24 px right of the label column; its height in px is 3 * gain
  const marks = await page.evaluate(() => {
    const box = document.querySelector("[data-wave-box]"); const canvas = box.querySelector("canvas");
    const k = canvas.width / canvas.getBoundingClientRect().width; const ctx = canvas.getContext("2d");
    const rows = JSON.parse(box.dataset.waveRows); const out = {}; let top = 0;
    const HEIGHT = { ecg: 64, pleth: 36, abp: 52, co2: 40 };
    for (const row of rows) {
      const rh = row.id.startsWith("ecg") ? 64 : HEIGHT[row.id] ?? 36;
      if (row.id.startsWith("ecg")) {
        const x = Math.round((52 + 5.5) * k); const data = ctx.getImageData(x, Math.round(top * k), 1, Math.round(rh * k)).data;
        let lo = Infinity, hi = -Infinity; for (let y = 0; y < Math.round(rh * k); y += 1) if (data[y * 4] > 120 && data[y * 4 + 1] > 120 && data[y * 4 + 2] > 120) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
        out[row.id] = hi >= lo ? (hi - lo + 1) / k : 0;
      }
      top += rh;
    }
    return out;
  });
  assert.ok(Math.abs(marks.ecg_ii - ii.gain * 3) <= 2, `lead II mark ${marks.ecg_ii} px for ${ii.gain} mm/mV`);
  assert.ok(Math.abs(marks.ecg_iii - iii.gain * 3) <= 2, `lead III mark ${marks.ecg_iii} px for ${iii.gain} mm/mV`);
  assert.ok(marks.ecg_ii < 30 || ii.gain === 10);
});
await check("EG3 R3 a lead-off rail (32767) is a gap, not a flat line on the row edge", async () => {
  // a copy of the fixture whose lead II holds rails for seconds 20-30 of the first minute
  const dir = join(priv, "wave-rails");
  cpSync(join(priv, WF), dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")); manifest.case_id = "wave-rails"; writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  const file = join(dir, "tracks/waves/ecg_ii/00000.bin");
  const buf = readFileSync(file); const view = new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2);
  for (let i = 20 * 250; i < 30 * 250; i += 1) view[i] = 32767;
  writeFileSync(file, Buffer.from(view.buffer, view.byteOffset, view.byteLength));
  await openWaves("wave-rails", "Surgeon", false);
  await caseSeek(28000); await settled();
  const during = (await ecgEdges()).find((r) => r.id === "ecg_ii");
  assert.equal(during.edge, 0, `rails drew ${during.edge} pixels on the edge`);
  await caseSeek(25000); await settled(); // 20-25 s of the 5 s window is all rail
  await page.locator('[data-wave-window-option="5"]').click(); await settled();
  const all = (await ecgEdges()).find((r) => r.id === "ecg_ii");
  assert.equal(all.any, 0, "a window of rails draws no trace at all");
  await page.locator('[data-wave-window-option="10"]').click();
});
await check("R7-1 the play control and the scrub bar are reachable without scrolling at 1440x900 in Surgeon and PACU when the strip is shown: directly under the film (under the tiles with no film), above the strip", async () => {
  const targets = [WF, ...realPacks.filter((item) => existsSync(join(priv, item.id, "tracks/waves/index.json"))).map((item) => item.id)];
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const id of targets) {
    for (const role of ["Surgeon", "PACU"]) {
      await openWaves(id, role, false);
      const film = await page.locator("[data-player] [data-film-pane]").count();
      const order = await page.evaluate(() => {
        const player = document.querySelector("[data-player]");
        const at = (sel) => player.querySelector(sel);
        const before = (a, b) => Boolean(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
        const t = at("[data-transport]"), tiles = at("[data-vitals-tiles]"), strip = at("[data-wave-strip]"), tl = at("[data-lane]");
        const filmEl = player.querySelector("[data-film-pane]");
        return { transportBeforeStrip: before(t, strip), tilesBeforeStrip: before(tiles, strip), transportBeforeTimeline: !tl || before(t, tl), filmBeforeTransport: !filmEl || before(filmEl, t), tilesBeforeTransport: before(tiles, t), tilesAfterTransport: before(t, tiles) };
      });
      assert.ok(order.transportBeforeStrip && order.transportBeforeTimeline, `${id}/${role}: transport above strip and timeline ${JSON.stringify(order)}`);
      assert.ok(order.filmBeforeTransport, `${id}/${role}: film above the transport`);
      if (!film) assert.ok(order.tilesBeforeTransport || !order.tilesAfterTransport, `${id}/${role}: no film: transport under the tiles ${JSON.stringify(order)}`);
      const slider = await page.locator('input[aria-label="Case time"]').first().boundingBox();
      const play = await page.getByRole("button", { name: /^(Play|Pause)$/ }).first().boundingBox();
      for (const [name, box] of [["scrub bar", slider], ["play", play]]) assert.ok(box && box.y >= 0 && box.y + box.height <= 900, `${id}/${role}: ${name} at ${box?.y}+${box?.height} is below the fold`);
    }
  }
});
await check("R5-T the player timecode is the room clock with the elapsed time beside it; timeline rows and alarm titles read the room clock, no T+ offsets", async () => {
  const targets = [WF, ...realPacks.map((item) => item.id)];
  for (const id of targets) {
    const api = await (await fetch(`${url}/api/cases/${id}`)).json();
    const t0 = api.manifest?.clock?.t0; if (!t0 || !Number.isFinite(Date.parse(t0))) continue;
    for (const role of ["Surgeon", "Night"]) {
      await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(700);
      await page.selectOption("#case-select", id);
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForSelector("[data-player-clock]", { timeout: 8000 });
      const ms = 125000;
      await page.locator('input[aria-label="Case time"]').first().evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(v)); el.dispatchEvent(new Event("input", { bubbles: true })); }, ms);
      await page.waitForTimeout(400);
      const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0); const off = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0;
      const want = new Date(Date.parse(t0) + ms + off).toISOString().slice(11, 19);
      const text = (await page.locator("[data-player-clock]").first().innerText()).replace(/\s+/g, " ");
      assert.ok(text.startsWith(want), `${id}/${role}: ${text} should start with ${want}`);
      assert.match(text, /^\d\d:\d\d:\d\d 00:02:05 \/ \d\d:\d\d:\d\d$/, `${id}/${role}: elapsed beside the clock: ${text}`);
      const titles = await page.locator("[data-player] [title], [data-player] [aria-label]").evaluateAll((nodes) => nodes.flatMap((n) => [n.getAttribute("title"), n.getAttribute("aria-label")]).filter(Boolean));
      assert.ok(!titles.some((t) => /\bT\+\d/.test(t)), `${id}/${role}: T+ in ${titles.find((t) => /\bT\+\d/.test(t))}`);
      const visible = await page.locator("[data-player]").innerText();
      assert.ok(!/\bT\+\d/.test(visible), `${id}/${role}: T+ offset in the player text`);
    }
  }
});
await check("R9 swearing is never listed in Not placed: dropped on its own, stripped from a sentence that has content; an old entry is not shown", async () => {
  const id = "np-r9";
  const asked = await npPost(id, { action: "ask" }, "surgeon-1");
  assert.equal(asked.status, 200);
  const swear = await npPost(id, { text: "Oh fuck this shit." }, "surgeon-1");
  assert.equal(swear.status, 200);
  assert.ok(!(swear.json.state.unplaced ?? []).some((u) => /fuck|shit/i.test(u.text)), "swearing alone is dropped");
  assert.equal((swear.json.state.unplaced ?? []).length, 0);
  const mixed = await npPost(id, { text: "The damn weather outside is lovely today." }, "surgeon-1");
  const list = mixed.json.state.unplaced ?? [];
  assert.equal(list.length, 1);
  assert.ok(!/damn/i.test(list[0].text) && /weather/.test(list[0].text), list[0].text);
});
await check("MK1 the film's burned-in date is covered: the pack's video.masks (or the viewer table for this case) draw an opaque patch over x 708-876, y 48-63 of the 900x720 frame, scaling with the video box and clear of the lane label, at 1440 and 390; a manifest list wins", async () => {
  const withMasks = realPacks.filter((item) => item.kind === "open" && (apis[item.id].video.masks ?? []).length);
  assert.ok(withMasks.length > 0 || !realPacks.some((item) => item.kind === "open"), "an open film pack carries a mask");
  const region = { x0: 708 / 900, x1: 876 / 900, y0: 48 / 720, y1: 63 / 720 };
  for (const item of withMasks) {
    const sizes = [];
    for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const ctx = await browser.newContext({ viewport: size });
      const p = await ctx.newPage();
      await p.goto(url, { waitUntil: "load" }); await p.waitForTimeout(700);
      await p.selectOption("#case-select", item.id);
      await p.getByRole("button", { name: "Surgeon", exact: true }).click();
      await p.waitForSelector("[data-film-pane]", { timeout: 8000 });
      await p.locator("[data-film-pane] video").first().waitFor({ timeout: 8000 });
      await p.waitForTimeout(600);
      const geo = await p.evaluate(() => {
        const pane = document.querySelector("[data-film-pane]").getBoundingClientRect();
        const masks = [...document.querySelectorAll("[data-film-mask]")].map((m) => { const r = m.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, bg: getComputedStyle(m).backgroundColor }; });
        const label = [...document.querySelectorAll("[data-film-pane] .absolute")].find((n) => /uppercase/.test(n.className) && n.querySelector("svg"))?.getBoundingClientRect();
        return { pane: { l: pane.left, t: pane.top, w: pane.width, h: pane.height }, masks, label: label ? { l: label.left, t: label.top, r: label.right, b: label.bottom } : null };
      });
      // the frame (900x720) inside the pane, object-contain
      const k = Math.min(geo.pane.w / 900, geo.pane.h / 720); const fw = 900 * k, fh = 720 * k;
      const fl = geo.pane.l + (geo.pane.w - fw) / 2, ft = geo.pane.t + (geo.pane.h - fh) / 2;
      const want = { l: fl + region.x0 * fw, r: fl + region.x1 * fw, t: ft + region.y0 * fh, b: ft + region.y1 * fh };
      const covered = geo.masks.some((m) => m.l <= want.l + 0.5 && m.r >= want.r - 0.5 && m.t <= want.t + 0.5 && m.b >= want.b - 0.5);
      assert.ok(covered, `${item.id}@${size.width}: the patch covers the date region ${JSON.stringify(want)} vs ${JSON.stringify(geo.masks)}`);
      for (const m of geo.masks) {
        assert.ok(!/rgba\(.*, 0\)|transparent/.test(m.bg) && !/rgba\(.*0\.\d+\)/.test(m.bg), `opaque: ${m.bg}`);
        assert.ok(m.l >= fl && m.r <= fl + fw + 1 && m.t >= ft && m.b <= ft + fh + 1, "inside the frame");
        if (geo.label) assert.ok(m.l >= geo.label.r || m.t >= geo.label.b || m.r <= geo.label.l || m.b <= geo.label.t, `${item.id}@${size.width}: the patch stays off the lane label`);
      }
      sizes.push(geo.masks[0].r - geo.masks[0].l);
      await ctx.close();
    }
    assert.ok(sizes[0] / sizes[1] > 1.5, `${item.id}: the patch scales with the video box (${sizes})`);
  }
});

// ---- r27 R28: the header blood-loss tile and the risk block read one resolver (a saved Blood loss line with a quantity is the note, typed or heard)
await check("R28-UI a saved Blood loss line shows the same value and mark on the tile (Surgeon, PACU) and in the block (PACU, Night): typed 900 mL on every real pack, a heard proposal with a quantity on the fixture", async () => {
  const tileOf = async () => page.evaluate(() => {
    const tile = document.querySelector("[data-metric=EBL]");
    return tile ? { text: tile.querySelector("p:last-child").firstChild?.textContent?.trim() ?? "", mark: tile.querySelector("[data-source-mark]")?.getAttribute("data-source-mark") ?? null } : null;
  });
  const seen = async (id, want) => {
    await page.goto(url, { waitUntil: "load" }); await page.waitForTimeout(800);
    if (id !== (await page.locator("#case-select option").first().getAttribute("value"))) await page.selectOption("#case-select", id);
    await page.waitForTimeout(600);
    for (const role of ["Surgeon", "PACU", "Night"]) {
      await page.getByRole("button", { name: role, exact: true }).click();
      await page.waitForTimeout(900);
      // the Night view has the block and no header tile
      if (role !== "Night") { const tile = await tileOf(); assert.deepEqual(tile, { text: want, mark: "ot_note" }, `${id} ${role}: tile ${JSON.stringify(tile)}`); }
      if (role !== "Surgeon") {
        await page.waitForSelector("[data-risk-block]", { timeout: 8000 });
        const block = await readRisk();
        assert.ok(block.ebl && block.ebl.toLowerCase().startsWith(`blood loss ${want}`.toLowerCase()), `${id} ${role}: block ${block.ebl}`);
        assert.equal(block.mark, "ot_note", `${id} ${role}: block mark`);
      }
    }
  };
  // heard source with a quantity (np-n24 holds the saved heard line from N24)
  const heard = await noteGet("np-n24", "r28-heard");
  assert.equal(lineIn(heard.state, "blood_loss")[0]?.source, "heard");
  await seen("np-n24", "1200 mL");
  let typedPacks = 0;
  for (const item of riskPacks) {
    const meta = JSON.parse(readFileSync(join(priv, item.id, "meta.json"), "utf8"));
    if (meta.record?.age_years < 16) continue;
    const put = await npPost(item.id, { text: "Blood loss 900 mL." }, `r28-${item.id}`);
    assert.equal(put.status, 200, item.id);
    assert.ok(lineIn(put.json.state, "blood_loss").some((line) => /900 mL/.test(line.text)), `${item.id}: filed under Blood loss`);
    await seen(item.id, "900 mL");
    typedPacks += 1;
  }
  assert.ok(typedPacks >= 1);
});

// (a refused stale request is an HTTP 409 the browser logs; the check that causes it expects it)
await check("0 console errors", async () => assert.deepEqual(consoleErrors.filter((text) => !/status of 409/.test(text)), []));
if (process.env.UI_DEBUG) console.log(consoleErrors.slice(0, 5));
await finish(browser);
