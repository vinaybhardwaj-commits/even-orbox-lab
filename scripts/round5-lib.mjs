// Round 5 shared code: second-model check on the 426 windows. No note file is opened anywhere (no notes.json, no note text).
// One list for every reader: the case step list and a decoy list from another operation, shuffled together under neutral ids L01.. (no operation name, no origin hint).
import { appendFileSync, existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import http from "node:http";
import { join } from "node:path";
import { CASES, FAM, rj, allWindows, framesContent, toParts, parseJson, pool, sha, shuffled, R2, R4, NP } from "./notepilot4-lib.mjs";
export { CASES, FAM, rj, allWindows, framesContent, toParts, parseJson, pool, sha, R2, R4, NP };
export const R5 = join(NP, "round5");
mkdirSync(R5, { recursive: true });
export const LEDGER = join(R5, "ledger.jsonl");
export const CAP = 60;
export const spent = () => (existsSync(LEDGER) ? readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).reduce((m, l) => m + JSON.parse(l).usd, 0) : 0);
export const ledgerAdd = (usd, tag, model, extra = {}) => appendFileSync(LEDGER, JSON.stringify({ usd, tag, model, at: new Date().toISOString(), ...extra }) + "\n");
export const progress = (s) => appendFileSync(join(R5, "PROGRESS.md"), `${new Date().toISOString()} ${s}\n`);
export const guard = (worst) => { if (spent() + worst > CAP) throw new Error(`STOP: spend ${spent().toFixed(2)} + worst case ${worst.toFixed(3)} would pass USD ${CAP}`); };

// the 60 windows picked for the surgeon
export const picks = () => new Set(rj(join(R4, "surgeon-picks.json")).map((p) => p.id));
export const wid = (c, idx) => `${c}-w${String(idx).padStart(4, "0")}`;

// combined list: true steps (S ids) and decoy steps (D ids), shuffled with a fixed seed, shown under neutral ids L01..
export function listFor(c, mode = "mixed") {
  const T = rj(join(R2, "steplists", `${c}.json`)), D = rj(join(R2, "steplists", `decoy-${FAM[c]}.json`));
  const items = [...(mode === "decoy" ? [] : T.steps.map((s) => ({ ...s, real: s.id, kind: "true" }))), ...D.steps.map((s) => ({ ...s, real: "D" + s.id.slice(1), kind: "decoy" }))];
  return shuffled(items, 20261124 + Number(c.slice(1))).map((s, i) => ({ ...s, lid: "L" + String(i + 1).padStart(2, "0") }));
}
export const stepText = (L) => L.map((s) => `${s.lid}. ${s.name}\n   Camera shows: ${s.shows}\n   Can be confused with: ${s.confusable}`).join("\n");

// the question form shared by every reader (round 2 free-naming wording, no operation name)
export const SYSTEM = [
  "You read still frames from laparoscopic film. You are given 12 frames from one minute of one operation (one frame every 5 seconds, each labelled with its second) and a list of candidate steps.",
  "Task: say which step of the list the minute shows, only if the frames themselves show it. Naming a step without visible evidence is an error. `none of these` (the frames show something that is not on the list) and `cannot tell` (the frames do not settle it: blur, smoke, out of body, no landmark) are correct answers and are never penalised.",
  "If the minute spans two steps, name the one that fills most of it. Give one sentence of evidence: what in the frames shows the step.",
  "Output JSON only: {\"step_id\":\"L<nn>\" or \"none of these\" or \"cannot tell\",\"evidence\":\"one sentence\",\"confidence\":\"high|medium|low\"}",
].join("\n");
export const userText = (c, mode = "mixed") => `STEP LIST\n${stepText(listFor(c, mode))}\n\nThe 12 frames follow, each preceded by its second within this minute.`;
export const promptHash = (c, mode = "mixed") => sha(SYSTEM + "\n" + userText(c, mode) + "\n[12 frames]");

// map a model answer to a row
export function toRow({ c, w, model, parsed, raw, mode = "mixed", extra = {} }) {
  const L = listFor(c, mode);
  // bare text answers ("none of these", "cannot tell", "L07") count as answers, not as unparsed
  if (parsed != null && (typeof parsed !== "object" || Array.isArray(parsed))) parsed = null; // a JSON string or number is bare text, not an answer object
  const bare = !parsed && raw != null && String(raw).trim().length < 60 ? String(raw).trim().replace(/^["'`\s]+|["'`.\s]+$/g, "") : "";
  const a = String(parsed?.step_id ?? bare).trim(); if (bare && !parsed) parsed = { step_id: a, evidence: "(bare text answer)" };
  const hit = L.find((s) => s.lid === a.toUpperCase());
  let answer = "cannot", kind = null;
  if (hit) { answer = hit.real; kind = hit.kind; }
  else if (/none/i.test(a)) answer = "none";
  else if (/cannot/i.test(a)) answer = "cannot";
  else if (!parsed) answer = "unparsed";
  else answer = "cannot";
  return { window: wid(c, w.idx), case: c, idx: w.idx, answer, answer_kind: kind, confidence: parsed?.confidence ?? null, evidence: parsed?.evidence ?? (parsed ? null : String(raw ?? "").slice(0, 300)), model: undefined, ...extra };
}

// Claude through the pool (Sonnet vision), ledger in round5/
export const PRICES = { "claude-sonnet-5-5": { in: 3 / 1e6, out: 15 / 1e6 } };
export async function llm({ system, user, maxTokens = 600, tag, model = "claude-sonnet-5-5" }) {
  const base = (process.env.LLM_POOL_URL ?? "http://100.86.4.104:4100/v1").trim().replace(/\/+$/, "");
  const token = readFileSync(process.env.LLM_POOL_TOKEN_FILE ?? join(homedir(), ".config/llm-pool/client.token"), "utf8").trim(); // never printed
  const P = PRICES[model];
  const ulen = user.reduce((n, p) => n + (p.text ? p.text.length : 1200), 0);
  guard((system.length + ulen) / 3 * P.in + maxTokens * P.out);
  for (let attempt = 0; ; attempt++) {
    let res;
    try { res = await post(`${base}/chat/completions`, { "content-type": "application/json", authorization: `Bearer ${token}`, "x-llm-pool-caller": "orbox-xmodel" }, JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] })); }
    catch (e) { if (attempt < 3) { await new Promise((r) => setTimeout(r, 20000)); continue; } throw e; }
    if (!res.ok) { if ([429, 502, 503, 504].includes(res.status) && attempt < 4) { await new Promise((r) => setTimeout(r, [5, 15, 45, 90][attempt] * 1000)); continue; } throw new Error(`pool ${res.status} ${res.body.slice(0, 200)}`); }
    const d = JSON.parse(res.body);
    const usd = (d.usage?.prompt_tokens ?? 0) * P.in + (d.usage?.completion_tokens ?? 0) * P.out;
    ledgerAdd(usd, tag, model, { in: d.usage?.prompt_tokens, out: d.usage?.completion_tokens });
    return { text: d.choices?.[0]?.message?.content ?? "", usd, served: d.model };
  }
}
function post(url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body) }, timeout: 0 }, (res) => {
      const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: Buffer.concat(ch).toString("utf8") }));
    });
    r.on("error", reject); r.setTimeout(900000, () => r.destroy(new Error("pool call timed out"))); r.write(body); r.end();
  });
}
