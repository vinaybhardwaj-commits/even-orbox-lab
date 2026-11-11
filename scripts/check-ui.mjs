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
};
notePack("seeded-note", { sheet: "even-tkr-v0", seed: seedFixture });
notePack("seed-no-sheet", { sheet: null, seed: seedFixture });
notePack("seed-broken", { sheet: "even-tkr-v0", seed: '{"sheet": "even-tkr-v0", "items": [' });

if (await fetch(url).then(() => true, () => false)) throw new Error(`port ${port} is already in use; set PORT`);
const server = spawn("npx", ["next", "start", "-p", String(port), "-H", host], { cwd: root, env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv }, stdio: "ignore", detached: true });
let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { failures += 1; console.log(`FAIL ${name}: ${error.message.split("\n")[0]}`); if (process.env.UI_DEBUG) console.log(error.message.split("\n").slice(1, 8).join("\n")); }
};
const finish = async (browser) => {
  await browser?.close().catch(() => undefined);
  try { process.kill(-server.pid); } catch {}
  rmSync(work, { recursive: true, force: true });
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nall UI checks passed");
  process.exit(failures ? 1 : 0);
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
    return (await player().locator(".grid-cols-4").innerText()).replace(/\s+/g, " ");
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

await check("F10 + text_en: flags in words or a dot; English main line with original beneath", async () => {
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
  assert.ok(/low confidence/i.test(text) && /loop/i.test(text));
  assert.equal(await pane.locator('[data-flag="hidden"]').count(), 1);
  assert.equal(await pane.locator('[data-flag="hidden"]').getAttribute("title"), "Capture note");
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
  await page.locator('input[aria-label="Case time"]').first().fill("22000");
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
      const tiles = flat(await player().locator(".grid-cols-4").innerText());
      assert.match(tiles, /HR \d+/, tiles);
      assert.match(tiles, /SpO₂ \d+%/, tiles);
      const green = await player().locator('path[stroke="#68d391"]').first().getAttribute("d");
      assert.ok((green.match(/L/g) ?? []).length > 20, "HR drawn as a line across 10 s rows");
      assert.equal((green.match(/M/g) ?? []).length, 1, "one run");
    }
    assert.ok((await page.locator("body").innerText()).includes("NIBP"), "cuff label");
  });
}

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

await check("N1 seeded pack opens already written: more than 8 sentences, none says Not yet stated, only the three source words", async () => {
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
  for (const word of words) assert.ok(["OT note", "Heard", "Film"].includes(word), word);
  assert.ok(words.has("OT note") && words.has("Heard") && words.has("Film"), [...words].join());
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
  assert.equal(await agent().locator("[data-note-slot=tourniquet] [data-source-mark]").textContent(), "Heard");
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
if (haveTkr && JSON.stringify((await (await fetch(`${url}/api/cases/${TKR}`)).json()).manifest.note_agent ?? null) !== "null") {
  await check("N9 TKR Surgeon opens with a filled note: more than 8 sentences, none says Not yet stated, a reconcile row, pick then Sign", async () => {
    await surgeon(TKR);
    const lines = await agent().locator("[data-note-line]").count();
    assert.ok(lines > 8, `${lines} sentences`);
    assert.ok(!/not yet stated/i.test(await agent().innerText()));
    assert.ok(!REMOVED.test(await agent().innerText()));
    assert.equal(await agent().locator("[data-note-slot=blood_loss] [data-reconcile]").count(), 1, "blood loss: said aloud vs written");
    assert.ok(await agent().getByRole("button", { name: /^Sign$/ }).isDisabled());
    await agent().locator("[data-note-slot=blood_loss] [data-pick]").first().click();
    await page.waitForTimeout(500);
    await agent().getByRole("button", { name: /^Sign$/ }).click();
    await page.waitForTimeout(600);
    assert.equal(await agent().getByText("signed", { exact: true }).count(), 1);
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
if (haveOpen && JSON.stringify((await (await fetch(`${url}/api/cases/${OPEN}`)).json()).manifest.note_agent ?? null) !== "null") {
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

await check("0 console errors", async () => assert.deepEqual(consoleErrors, []));
if (process.env.UI_DEBUG) console.log(consoleErrors.slice(0, 5));
await finish(browser);
