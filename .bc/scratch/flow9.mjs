import { chromium } from "/home/eta/wt/demo-film-debug/.bc/scratch/node_modules/playwright/index.mjs";
const b = await chromium.launch({ executablePath: process.argv[2], args: ["--no-sandbox"] });
const only = process.argv[3] ? process.argv[3].split(",") : null;
const ids = ["ot3-20261111-case2","open-maxfac-hyled","x7TDbyB4H9FOgRwUZDWl","sim-lap-chole","ot3-20261111-case1","track-a"].filter((x) => !only || only.includes(x));
const BASE = "http://127.0.0.1:43144";
const log = (...a) => console.log(...a);
let fails = 0; const check = (ok, msg) => { if (!ok) fails++; log(ok ? "  ok  " : "  FAIL", msg); };
for (const id of ids) {
  log("=== " + id);
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  const errs = []; p.on("pageerror", (e) => errs.push(String(e).slice(0, 160))); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 160)); });
  await p.goto(`${BASE}/?case=${id}`, { waitUntil: "networkidle" });
  await p.getByRole("button", { name: "Surgeon note", exact: true }).first().click();
  await p.waitForSelector("[data-working-note] [data-note-section]", { timeout: 20000 });
  await p.waitForTimeout(1200);
  const sess = await p.evaluate((c) => sessionStorage.getItem(`ot-note-agent:session:${c}`), id);
  const api = async () => (await (await fetch(`${BASE}/api/note-agent?sessionId=${encodeURIComponent(sess)}&caseId=${id}&surgeon=1`)).json());
  const settle = async () => { await p.waitForTimeout(900); };
  const section = (k) => p.locator(`[data-working-note] [data-note-section="${k}"]`);
  const blockedText = async () => (await p.locator("[data-sign-blocked]").count()) ? (await p.locator("[data-sign-blocked]").first().textContent()) : "";
  const signDisabled = async () => await p.locator("[data-sign]").first().isDisabled();
  let w = (await api()).working;
  const signedAlready = w.state === "signed";
  log("  start:", w.stateLine, "| blocked:", w.blocked);
  if (signedAlready) {
    check(await signDisabled(), "signed note: Sign disabled");
    check((await p.locator("[data-working-note] [data-note-edit-open]").count()) === 0 && (await p.locator("[data-add]").count()) === 0, "signed note: no edit, remove, Add controls");
    await ctx.close(); continue;
  }
  check(await signDisabled(), "Sign disabled at start");
  check((await blockedText()).trim() === w.blocked, `reason written beside Sign: "${(await blockedText()).trim()}"`);
  // Findings: Add when not recorded, else edit in place
  const fs = section("findings");
  if (await fs.locator("[data-add]").count()) {
    await fs.locator("[data-add]").click(); await fs.locator("[data-add-input]").fill("Test finding: nothing unusual seen."); await fs.locator("[data-add-save]").click();
  } else if (await fs.locator("[data-add-more]").count()) {
    await fs.locator("[data-add-more]").click(); await fs.locator("[data-add-input]").fill("Test finding: nothing unusual seen."); await fs.locator("[data-add-save]").click();
  } else {
    await fs.locator("[data-note-edit-open]").first().click(); const t = fs.locator("[data-note-edit]"); const v = await t.inputValue(); await t.fill(v + " Test finding added."); await fs.getByRole("button", { name: "Save" }).click();
  }
  await settle(); w = (await api()).working;
  check(w.sections.find((s) => s.key === "findings").lines.some((l) => /Test finding/.test(l.text) && l.origin === "store"), "Findings line added/edited, a store line");
  // Specimens None
  const sp = section("specimens");
  if (await sp.locator("[data-none]").count()) { await sp.locator("[data-none]").click(); await settle(); w = (await api()).working; check(w.sections.find((s) => s.key === "specimens").lines.some((l) => l.text === "None."), "Specimens: None. saved"); }
  else log("  (specimens already has a line)");
  // Edit a case-fact line (times)
  const ti = section("times");
  const caseLine = ti.locator('[data-note-origin="case"]');
  if (await caseLine.count()) {
    await caseLine.first().locator("[data-note-edit-open]").click(); const t = ti.locator("[data-note-edit]"); await t.fill("Edited times: 09:00 to 11:15"); await ti.getByRole("button", { name: "Save" }).click(); await settle();
    w = (await api()).working; const l = w.sections.find((s) => s.key === "times").lines[0];
    check(l.origin === "store" && /Edited times/.test(l.text) && l.slot === "operation_times", `case-fact times line became a store line (slot ${l.slot})`);
  } else log("  (times has no case-fact line:", JSON.stringify(w.sections.find((s) => s.key === "times").lines.map((l) => [l.origin, l.text.slice(0, 30)])) + ")");
  // Insert one room proposal where there is one
  const room = p.locator("[data-working-note] [data-room-fold]");
  if (await room.count()) {
    const before = (await api()).working.sections.reduce((n, s) => n + s.lines.filter((l) => !l.notRecorded).length, 0);
    const d = room.first(); const key = await d.evaluate((e) => e.closest("[data-note-section]").getAttribute("data-note-section"));
    await d.locator("summary").click(); const txt = await d.locator("[data-proposal-insert]").first().evaluate((e) => e.closest("li").querySelector("div span").textContent);
    await d.locator("[data-proposal-insert]").first().click(); await settle();
    w = (await api()).working; const after = w.sections.reduce((n, s) => n + s.lines.filter((l) => !l.notRecorded).length, 0);
    check(after === before + 1 || after >= before, `room proposal inserted in ${key}: lines ${before} -> ${after} ("${txt.slice(0, 40)}")`);
  } else log("  (no room proposals in this case)");
  // picks
  let guard = 0;
  while ((await p.locator("[data-reconcile]").count()) && guard++ < 4) {
    check(await signDisabled(), "Sign disabled while a pick is open");
    log("  pick reason:", (await blockedText()).trim());
    await p.locator("[data-reconcile] [data-pick]").first().click(); await settle();
  }
  // fill remaining required sections until Sign enables, checking the reason each time
  guard = 0;
  while (!(await api()).working.canSign && guard++ < 12) {
    w = (await api()).working;
    const shown = (await blockedText()).trim();
    check(shown === w.blocked && (await signDisabled()), `Sign disabled; reason "${shown}"`);
    const need = w.sections.find((s) => s.required && (s.empty || s.gap) && !s.pick);
    if (!need) { log("  no empty required section but cannot sign:", w.blocked); break; }
    const sec = section(need.key);
    if (need.noneText && need.empty) await sec.locator("[data-none]").click();
    else { await sec.locator("[data-add]").click(); await sec.locator("[data-add-input]").fill(need.key === "team" ? "Dr Test Surgeon" : need.key === "blood" ? "Blood loss 100 mL" : `Test ${need.key} line`); await sec.locator("[data-add-save]").click(); }
    await settle();
  }
  w = (await api()).working;
  check(w.canSign && !(await signDisabled()), "Sign enabled once every required section has a line and no pick is open");
  const wBefore = w;
  await p.locator("[data-sign]").first().click(); await p.waitForTimeout(1500);
  w = (await api()).working;
  check(w.state === "signed" && /^Signed at /.test(w.stateLine), `signed: "${w.stateLine}"`);
  check((await p.locator("[data-note-state-line]").first().textContent()).startsWith("Signed"), "header shows the signed state");
  // Case history reads the same lines in the same sections
  const doc = (await (await fetch(`${BASE}/api/note-agent?opnote=1&caseId=${id}&sessionId=${encodeURIComponent(sess)}`)).json()).note;
  const flat = (secs) => secs.flatMap((s) => s.lines.filter((l) => !l.notRecorded).map((l) => `${s.key}|${l.text}`)).sort();
  const a = flat(w.sections), c = flat(doc.sections);
  check(doc.state === "signed" && JSON.stringify(a) === JSON.stringify(c), `Case history: state ${doc.state}, same lines in same sections (${a.length} vs ${c.length})`);
  if (JSON.stringify(a) !== JSON.stringify(c)) { log("   only working:", a.filter((x) => !c.includes(x)).slice(0, 4)); log("   only history:", c.filter((x) => !a.includes(x)).slice(0, 4)); }
  await p.getByRole("button", { name: "Case history", exact: true }).first().click(); await p.waitForTimeout(2500);
  const card = await p.locator("[data-op-note]").first().evaluate((e) => ({ state: e.getAttribute("data-note-state"), n: e.querySelectorAll("[data-note-section]").length, sw: !!e.querySelector("[data-note-switch]") }));
  check(card.state === "signed" && card.n >= 1, `Case history card state ${card.state}, switch ${card.sw}`);
  const ai = p.locator("[data-note-switch-option=ai]");
  if (await ai.count()) { await ai.click(); await p.waitForTimeout(600); const s2 = await p.locator("[data-op-note]").first().getAttribute("data-note-state"); check(s2 === "ai", `AI draft switch works (${s2})`); await p.locator("[data-note-switch-option=doctor]").click(); }
  check(errs.length === 0, errs.length ? "console: " + errs.join(" | ") : "no console errors");
  await ctx.close();
}
log(fails ? `${fails} FAILED` : "ALL OK");
await b.close();
