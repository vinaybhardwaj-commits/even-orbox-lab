// Note pilot round 2 shared code. Claude through the t4 pool (any model id), Qwen3-VL on Bedrock direct (frames),
// one round-2 ledger (USD 40 hard cap for this round), JSON parsing. Reads no note file anywhere.
import { appendFileSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import http from "node:http";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
export const NP = join(homedir(), "eta-data/orbox-staging/film/note-pilot");
export const R2 = join(NP, "round2");
mkdirSync(R2, { recursive: true });
export const CASES = ["C118", "C104", "C121", "C224"];
export const MODEL = "claude-sonnet-5-5";
export const OPUS = "claude-opus-5-5";
export const QWEN = "qwen.qwen3-vl-235b-a22b";
// USD per token. Qwen: price of build-captions.mjs. Sonnet: as round 1. Opus: ASSUMED 15/75 per million (not listed anywhere in this repo), so the cap is on the safe side.
export const PRICES = { [MODEL]: { in: 3 / 1e6, out: 15 / 1e6 }, [OPUS]: { in: 15 / 1e6, out: 75 / 1e6 }, [QWEN]: { in: 0.62 / 1e6, out: 3.13 / 1e6 } };
const LEDGER = join(R2, "ledger.jsonl");
export const CAP = 40;
export const spent = () => (existsSync(LEDGER) ? readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).reduce((m, l) => m + JSON.parse(l).usd, 0) : 0);
export const ledgerAdd = (usd, tag, model) => appendFileSync(LEDGER, JSON.stringify({ usd, tag, model, at: new Date().toISOString() }) + "\n");
const guard = (worst) => { if (spent() + worst > CAP) throw new Error(`STOP: spend ${spent().toFixed(2)} + worst case ${worst.toFixed(3)} would pass USD ${CAP}`); };
export const sha = (s) => createHash("sha256").update(s).digest("hex");
export const fmtT = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`;

// text model through the pool; `model` defaults to Sonnet
export async function llm({ system, user, maxTokens = 8000, tag, model = MODEL }) {
  const base = (process.env.LLM_POOL_URL ?? "http://100.86.4.104:4100/v1").trim().replace(/\/+$/, "");
  const token = readFileSync(process.env.LLM_POOL_TOKEN_FILE ?? join(homedir(), ".config/llm-pool/client.token"), "utf8").trim(); // never printed
  const P = PRICES[model];
  guard((system.length + user.length) / 3 * P.in + maxTokens * P.out);
  for (let attempt = 0; ; attempt++) {
    let res;
    try { res = await post(`${base}/chat/completions`, { "content-type": "application/json", authorization: `Bearer ${token}`, "x-llm-pool-caller": "orbox-notepilot2" },
      JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] })); }
    catch (e) { if (attempt < 3) { await new Promise((r) => setTimeout(r, 20000)); continue; } throw e; }
    if (!res.ok) {
      if ([429, 502, 503, 504].includes(res.status) && attempt < 4) { await new Promise((r) => setTimeout(r, [5, 15, 45, 90][attempt] * 1000)); continue; }
      throw new Error(`pool ${res.status} ${res.body.slice(0, 200)}`);
    }
    const d = JSON.parse(res.body);
    const usd = (d.usage?.prompt_tokens ?? 0) * P.in + (d.usage?.completion_tokens ?? 0) * P.out;
    ledgerAdd(usd, tag, model);
    return { text: d.choices?.[0]?.message?.content ?? "", usd, stop: d.choices?.[0]?.finish_reason, served: d.model };
  }
}
export const sonnet = (o) => llm({ ...o, model: MODEL });

// Qwen3-VL on Bedrock direct through bedrock_converse.py (AWS profile "bedrock"; no key file opened here)
const HERE = dirname(fileURLToPath(import.meta.url));
const PY = process.env.CAPTIONS_PY ?? join(homedir(), ".venvs/captions-qwen/bin/python");
export function qwen({ system, content, maxTokens = 1200, temperature = 0.2, tag }) {
  const P = PRICES[QWEN];
  const input = JSON.stringify({ model_id: QWEN, region: "ap-south-1", profile: "bedrock", system, max_tokens: maxTokens, temperature, content });
  guard(content.reduce((n, c) => n + (c.text ? c.text.length / 3 : 1500), 0) * P.in + maxTokens * P.out);
  return new Promise(async (resolve, reject) => {
    for (let attempt = 0; ; attempt++) {
      const out = await new Promise((ok) => { const p = execFile(PY, [join(HERE, "bedrock_converse.py")], { maxBuffer: 1 << 26 }, (e, so, se) => ok({ so, se })); p.stdin.end(input); });
      let r; try { r = JSON.parse(out.so); } catch { r = { ok: false, error_code: "HelperFailed", error_message: String(out.se).slice(-300) }; }
      if (r.ok) { const usd = (r.usage.inputTokens ?? 0) * P.in + (r.usage.outputTokens ?? 0) * P.out; ledgerAdd(usd, tag, QWEN); return resolve({ text: r.text, usd, inTok: r.usage.inputTokens, outTok: r.usage.outputTokens, ms: r.latency_ms, stop: r.stop_reason }); }
      if (/Throttling|ModelTimeout|ServiceUnavailable|InternalServer|ModelNotReady|HelperFailed/.test(r.error_code ?? "") && attempt < 4) { await new Promise((k) => setTimeout(k, [5, 15, 45, 90][attempt] * 1000)); continue; }
      return reject(new Error(`bedrock ${r.error_code}: ${r.error_message}`));
    }
  });
}
export function parseJson(t) {
  const s = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
  try { return JSON.parse(s); } catch { /* fall through */ }
  const a = s.indexOf("{"), b = s.lastIndexOf("}"), c = s.indexOf("["), d = s.lastIndexOf("]");
  for (const [i, j] of (c >= 0 && (a < 0 || c < a) ? [[c, d], [a, b]] : [[a, b], [c, d]])) { if (i >= 0 && j > i) { try { return JSON.parse(s.slice(i, j + 1)); } catch { /* next */ } } }
  return null;
}
// run async jobs with at most n in flight
export async function pool(items, n, fn) {
  let i = 0; const out = new Array(items.length);
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}
function post(url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body) }, timeout: 0 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    r.on("error", reject); r.setTimeout(900000, () => r.destroy(new Error("pool call timed out after 900 s"))); r.write(body); r.end();
  });
}
