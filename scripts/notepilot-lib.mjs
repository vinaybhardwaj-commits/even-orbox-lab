// Shared by the note pilot scripts: Claude Sonnet through the t4 pool (same route as build-captions.mjs --route pool),
// one spend ledger for the pilot (USD 40 hard cap for all model calls, reader included), JSON parsing.
import { appendFileSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import http from "node:http";
import { join } from "node:path";
export const NP = join(homedir(), "eta-data/orbox-staging/film/note-pilot");
export const MODEL = "claude-sonnet-5-5";
const PRICE = { in: 3 / 1e6, out: 15 / 1e6 };
const LEDGERS = [join(NP, "reader-state/ledger.jsonl"), join(NP, "text-ledger.jsonl")];
export const CAP = 40;
export const spent = () => LEDGERS.reduce((n, f) => n + (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).reduce((m, l) => m + JSON.parse(l).usd, 0) : 0), 0);
export async function sonnet({ system, user, maxTokens = 8000, tag }) {
  const base = (process.env.LLM_POOL_URL ?? "http://100.86.4.104:4100/v1").trim().replace(/\/+$/, "");
  const tokFile = process.env.LLM_POOL_TOKEN_FILE ?? join(homedir(), ".config/llm-pool/client.token");
  const token = readFileSync(tokFile, "utf8").trim(); // never printed
  // worst case for the next call: its input at the price plus max output tokens
  const worst = (system.length + user.length) / 3 * PRICE.in + maxTokens * PRICE.out;
  if (spent() + worst > CAP) throw new Error(`STOP: spend ${spent().toFixed(2)} + worst case ${worst.toFixed(2)} would pass USD ${CAP}`);
  for (let attempt = 0; ; attempt++) {
    const res = await post(`${base}/chat/completions`, { "content-type": "application/json", authorization: `Bearer ${token}`, "x-llm-pool-caller": "orbox-notepilot" },
      JSON.stringify({ model: MODEL, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] }));
    if (!res.ok) {
      if ([429, 502, 503, 504].includes(res.status) && attempt < 4) { await new Promise((r) => setTimeout(r, [5, 15, 45, 90][attempt] * 1000)); continue; }
      throw new Error(`pool ${res.status} ${res.body.slice(0, 200)}`);
    }
    const d = JSON.parse(res.body);
    const usd = (d.usage?.prompt_tokens ?? 0) * PRICE.in + (d.usage?.completion_tokens ?? 0) * PRICE.out;
    appendFileSync(join(NP, "text-ledger.jsonl"), JSON.stringify({ usd, tag, at: new Date().toISOString() }) + "\n");
    return { text: d.choices?.[0]?.message?.content ?? "", usd, stop: d.choices?.[0]?.finish_reason, served: d.model };
  }
}
export function parseJson(t) {
  const s = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
  try { return JSON.parse(s); } catch { /* fall through */ }
  const a = s.indexOf("{"), b = s.lastIndexOf("}"), c = s.indexOf("["), d = s.lastIndexOf("]");
  for (const [i, j] of (c >= 0 && (a < 0 || c < a) ? [[c, d], [a, b]] : [[a, b], [c, d]])) { if (i >= 0 && j > i) { try { return JSON.parse(s.slice(i, j + 1)); } catch { /* next */ } } }
  return null;
}

// plain http: no header or body timeout (a long merge call can take more than 5 minutes; fetch gives up at 300 s)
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
