#!/usr/bin/env node
// Browser + HTTP checks against a production build (npm run build first).
// Starts its own `next start` on PORT (default 43391) with a temporary private-cases dir.
// Needs the Playwright install from ~/.cache/eta-browser-check (see scripts/ui-text.mjs).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { launch, lapRoleText } from "./ui-text.mjs";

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

symlinkSync(join(root, "scripts/fixtures/role-pack"), join(priv, "role-fixture")); // theatre roles, tagged lines, tricky device log

// The composed TKR pack, when this machine has it: linked into the private folder, never copied.
const TKR = "x7TDbyB4H9FOgRwUZDWl";
const privateBase = process.env.ORBOX_PRIVATE_CASES_DIR ?? join(homedir(), "eta-data/orbox-private-cases");
const tkrDir = join(privateBase, TKR);
const haveTkr = existsSync(join(tkrDir, "manifest.json"));
if (haveTkr) symlinkSync(tkrDir, join(priv, TKR));
const OPEN = "open-maxfac-hyled";
const openDir = join(privateBase, OPEN);
const haveOpen = existsSync(join(openDir, "manifest.json"));
if (haveOpen) symlinkSync(openDir, join(priv, OPEN));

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
  if (id === "seeded-note") {
    // The Heard items of the fixture cite these lines; a Heard item whose cite is not in the case is ignored.
    mkdirSync(join(dir, "tracks"), { recursive: true });
    const lines = [["fx-1", 120000, "Spinal anaesthesia was given before positioning."], ["fx-2", 180000, "Cefuroxime and tranexamic acid before incision."], ["fx-3", 1500000, "Blood loss about 500 ml."], ["fx-4", 1560000, "Compression dressing applied."]];
    writeFileSync(join(dir, "tracks/transcript.jsonl"), `${lines.map(([lineId, t, text]) => JSON.stringify({ id: lineId, t_rel_ms: t, t_end_ms: t + 4000, role: "surgeon", text })).join("\n")}\n`);
    manifest.sources = [...new Set([...(manifest.sources ?? []), "transcript"])];
    writeFileSync(manifestPath, JSON.stringify(manifest));
  }
};
notePack("seeded-note", { sheet: "even-tkr-v0", seed: seedFixture });
const plainSeed = JSON.stringify({ sheet: "even-tkr-v0", items: [{ slot: "drain", text: "No drain.", source: "none", t_rel_ms: null }] });
notePack("seeded-plain", { sheet: "even-tkr-v0", seed: plainSeed });
notePack("seeded-plain-b", { sheet: "even-tkr-v0", seed: plainSeed });
notePack("seed-no-sheet", { sheet: null, seed: seedFixture });
notePack("seed-broken", { sheet: "even-tkr-v0", seed: '{"sheet": "even-tkr-v0", "items": [' });
// milestones.json in the interim (wrong) shape: the case must load with no milestones and no error.
pack(join(priv, "interim-milestones"));
writeFileSync(join(priv, "interim-milestones/derived/milestones.json"), readFileSync(join(root, "scripts/fixtures/milestones-interim.json")));

if (await fetch(url).then(() => true, () => false)) throw new Error(`port ${port} is already in use; set PORT`);
const server = spawn("npx", ["next", "start", "-p", String(port), "-H", host], { cwd: root, env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv }, stdio: "ignore", detached: true });
let failures = 0;
let passes = 0;
let skips = 0;
let blockedSkips = 0;
/** A check that did not run. It is a failure when the pack declares note_agent (the seeded checks must run there). */
const skip = (name, reason, blocking = false) => { skips += 1; if (blocking) blockedSkips += 1; console.log(`SKIP ${name}: ${reason}`); };
const check = async (name, fn) => {
  try { await fn(); passes += 1; console.log(`PASS ${name}`); } catch (error) { failures += 1; console.log(`FAIL ${name}: ${error.message.split("\n")[0]}`); if (process.env.UI_DEBUG) console.log(error.message.split("\n").slice(1, 8).join("\n")); }
};
const finish = async (browser) => {
  await browser?.close().catch(() => undefined);
  try { process.kill(-server.pid); } catch {}
  rmSync(work, { recursive: true, force: true });
  console.log(`\nPASS ${passes} / FAIL ${failures} / SKIP ${skips}`);
  console.log(failures ? `${failures} check(s) FAILED` : blockedSkips ? `${blockedSkips} seeded check(s) skipped while the pack declares note_agent` : "all UI checks passed");
  process.exit(failures || blockedSkips ? 1 : 0);
};
for (let i = 0; i < 60; i += 1) {
  try { if ((await fetch(url)).ok) break; } catch {}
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
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(String(e)));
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

await check("F3 captions need film: none without film; model line with film; placeholder never shown", async () => {
  await mock("sim-lap-chole", noFilm);
  await load();
  assert.equal(await page.locator('button:has-text("CC")').first().isDisabled(), true, "CC disabled without film");
  assert.equal(await page.locator("[data-caption-model]").count(), 0);
  assert.ok(!(await page.locator("body").innerText()).includes("Film read by"));
  await unmock("sim-lap-chole");
  for (const [model, line] of [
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
    if (line) assert.equal((await page.locator("[data-caption-model]").innerText()).trim(), line);
    else assert.equal(await page.locator("[data-caption-model]").count(), 0, "no model => no line");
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
  assert.ok((await first.innerText()).startsWith("T+0:00") && (await first.innerText()).includes("hello wound"));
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
  await page.waitForSelector("text=Film not in this drop");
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
    assert.equal(Number(await page.locator('input[aria-label="Case time"]').first().inputValue()), Math.floor(first.t_rel_ms / 1000) * 1000, "seeks (slider steps are 1 s)");
  });
  await check("C TKR no-film vitals: trace runs on 10 s rows, tiles read, alarms lane seeks", async () => {
    await load(TKR);
    assert.equal(api.alarms.length, 2);
    const lane = page.locator("[data-lane=ALARMS]");
    assert.equal(await lane.locator("button").count(), api.alarms.length);
    for (const alarm of api.alarms) {
      await lane.locator(`button[aria-label^="Seek to"]`).nth(api.alarms.indexOf(alarm)).click();
      await page.waitForTimeout(200);
      assert.equal(Number(await page.locator('input[aria-label="Case time"]').first().inputValue()), Math.floor(alarm.t_start / 1000) * 1000);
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
const CASE_IDS = ["sim-lap-chole", "track-a", FIX, ...(haveTkr ? [TKR] : []), ...(haveOpen ? [OPEN] : [])];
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
  await page.locator('[data-lane=ALARMS] button[aria-label*="EtCO2"]').first().evaluate((el) => el.click());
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
  const refused = await fetch(`${url}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "sign", sessionId: "check-fresh-session", caseId: "seeded-note" }) });
  assert.equal(refused.status, 409);
});
await check("N4 open questions list the empty slots; typing an answer fills one", async () => {
  await surgeon("seeded-note", true);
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
  await surgeon("seeded-note");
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
    await agent().getByRole("button", { name: /^Sign$/ }).click();
    await page.waitForTimeout(600);
    assert.equal(await agent().getByText("signed", { exact: true }).count(), 1);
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
  for (let n = 0; n < 201 && last === 200; n += 1) last = (await post("/api/note-agent", { sessionId: "s-many", caseId: "seeded-plain", text: `line ${n}` })).status;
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
  assert.equal((await post("/api/note-agent", { sessionId, caseId: "seeded-plain", text: "Tourniquet inflated at 300 mmHg for 70 minutes." })).status, 200);
  const before = JSON.stringify((await noteGet("seeded-plain", sessionId)).state);
  assert.ok(before.includes("Tourniquet inflated"));
  assert.equal((await post("/api/note-agent", { sessionId, caseId: "seeded-plain-b", text: "Tourniquet inflated at 250 mmHg." })).status, 200);
  assert.equal(JSON.stringify((await noteGet("seeded-plain", sessionId)).state), before, "first case's note is unchanged");
  assert.ok(JSON.stringify((await noteGet("seeded-plain-b", sessionId)).state).includes("250 mmHg"));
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
  assert.ok(a.includes("14 to 18 per minute") && a.includes("14 to 18 at T+0:10:00"), a.slice(0, 300));
  assert.ok((await ask("Any ventilation changes?")).includes("14 to 18 at T+0:10:00"));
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
  assert.ok(/06:46/.test(a) && /06:54/.test(a) && /ephedrine/i.test(a) && !/next cycle/i.test(a), a.slice(0, 400));
  a = await askNight("When was the spinal given?");
  assert.ok(/06:19/.test(a) && /06:34/.test(a) && !/07:10|proceeded/.test(a), a.slice(0, 400));
  a = await askNight("What time did the operation start?");
  assert.ok(/06:08/.test(a) && /patient on the table/i.test(a) && !/Not in this record\./.test(a), a.slice(0, 400));
  a = await askNight("When did surgery end?");
  assert.ok(/11:25/.test(a) && /table empty/i.test(a), a.slice(0, 400));
  assert.ok(/Not in this record\./.test(await askNight("What was the tourniquet time?")));
  a = await askNight("Was the Time Out completed?");
  assert.ok(!/\bT[1-7]\b/.test(a) && /5 of 7 items heard/.test(a), a.slice(0, 400));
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
await check("R4-UI4 F8 lap film cards: absent film shows the card with no status word and no button; present film shows no 'film ready'; lap note has no 'Not yet stated', PAC reads Not in this pack", async () => {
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
  assert.ok(/Not in this pack/.test(await page.locator("body").innerText()));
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

await check("0 console errors", async () => assert.deepEqual(consoleErrors, []));
if (process.env.UI_DEBUG) console.log(consoleErrors.slice(0, 5));
await finish(browser);
