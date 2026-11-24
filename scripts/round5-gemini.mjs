#!/usr/bin/env node
// Round 5 checker 1: Gemini on Vertex AI as an independent reader. Same prompt, frames and list as every other round 5 reader.
// Credentials are not handled here: set VERTEX_ACCESS_TOKEN (for example from `gcloud auth print-access-token`), VERTEX_PROJECT and VERTEX_LOCATION (default us-central1) in the environment. Nothing is printed.
// Usage: node round5-gemini.mjs --model <vertex model id> [--conc 4] [--only60] [--price-in 1.25 --price-out 10] [--dry]
// Prices are USD per million tokens (default is Pro-class, so the USD 60 cap errs on the safe side).
import { appendFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { R5, CASES, allWindows, framesContent, parseJson, pool, SYSTEM, userText, promptHash, toRow, picks, wid, spent, guard, ledgerAdd, progress } from "./round5-lib.mjs";
const argv = process.argv.slice(2), flag = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const MODEL = flag("--model"), CONC = Number(flag("--conc", "4")), ONLY60 = argv.includes("--only60"), DRY = argv.includes("--dry"), PIN = Number(flag("--price-in", "1.25")) / 1e6, POUT = Number(flag("--price-out", "10")) / 1e6;
if (!MODEL) { console.error("--model required"); process.exit(2); }
const tok = process.env.VERTEX_ACCESS_TOKEN, project = process.env.VERTEX_PROJECT, loc = process.env.VERTEX_LOCATION ?? "us-central1";
if (!DRY && (!tok || !project)) { console.error("set VERTEX_ACCESS_TOKEN and VERTEX_PROJECT"); process.exit(2); }
const url = `https://${loc === "global" ? "" : loc + "-"}aiplatform.googleapis.com/v1/projects/${project}/locations/${loc}/publishers/google/models/${MODEL}:generateContent`;
const dir = join(R5, "gemini"); mkdirSync(dir, { recursive: true }); const P = picks();
for (const c of CASES) {
  const f = join(dir, `${c}.jsonl`), have = new Set(existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).window) : []);
  const W = allWindows(c).filter((w) => !have.has(wid(c, w.idx)) && (!ONLY60 || P.has(wid(c, w.idx)))).sort((a, b) => Number(P.has(wid(c, b.idx))) - Number(P.has(wid(c, a.idx))) || a.idx - b.idx);
  if (DRY) { console.log(c, "todo", W.length, "prompt sha", promptHash(c).slice(0, 12)); continue; }
  let done = 0, fail = 0;
  await pool(W, CONC, async (w) => {
    try {
      const parts = [{ text: userText(c) }, ...framesContent(w).map((x) => (x.text != null ? { text: x.text } : { inlineData: { mimeType: "image/jpeg", data: x.image_b64 } }))];
      guard(0.05);
      const body = { systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: "user", parts }], generationConfig: { temperature: 0.2, maxOutputTokens: 2000, responseMimeType: "application/json" } };
      let d, r;
      for (let a = 0; a < 4; a++) { r = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: JSON.stringify(body) }); if (r.ok) { d = await r.json(); break; } if (![429, 500, 503].includes(r.status)) throw new Error(`vertex ${r.status}`); await new Promise((k) => setTimeout(k, [5, 15, 45, 90][a] * 1000)); }
      if (!d) throw new Error("vertex retries exhausted");
      const text = (d.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join(""), u = d.usageMetadata ?? {}, usd = (u.promptTokenCount ?? 0) * PIN + ((u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0)) * POUT;
      ledgerAdd(usd, `gemini-${c}`, MODEL, { in: u.promptTokenCount, out: u.candidatesTokenCount, thoughts: u.thoughtsTokenCount });
      appendFileSync(f, JSON.stringify({ ...toRow({ c, w, parsed: parseJson(text), raw: text }), model: d.modelVersion ?? MODEL, model_pinned: MODEL, prompt_hash: promptHash(c), usd }) + "\n"); done++;
    } catch (e) { fail++; console.error(c, w.idx, e.message); if (/STOP:/.test(e.message)) process.exit(3); }
  });
  console.log(c, "windows", W.length, "done", done, "fail", fail, "spend", spent().toFixed(2)); progress(`gemini ${c}: ${W.length} done ${done} fail ${fail}`);
}
