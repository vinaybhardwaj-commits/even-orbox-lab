#!/usr/bin/env node
// The sort call alone, by model alias (BRIEF-v2p3e Z6): latency p50/p95/max and placement accuracy against the expectations of bench-note.mjs (the sections a fact may land in, and must), N runs each.
// Run: node scripts/bench-sort.mjs --aliases sonnet,haiku --runs 3   (needs the pool env of the server: LLM_POOL_URL and LLM_POOL_TOKEN_FILE)
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true });
const { SORT_SYSTEM, sortPrompt, parseSort } = await jiti.import(`${process.cwd()}/src/lib/note-agent/sort.ts`);
const { wordsToDigits } = await jiti.import(`${process.cwd()}/src/lib/note-agent/numwords.ts`);
const args = process.argv.slice(2);
const flag = (name, fallback) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : fallback; };
const aliases = flag("--aliases", "sonnet,haiku").split(",");
const runs = Number(flag("--runs", "3"));
const src = readFileSync(`${process.cwd()}/scripts/bench-note.mjs`, "utf8");
const grab = (name) => { const start = src.indexOf(`const ${name} = `); const open = src.indexOf(name === "COMMON" ? "[" : "{", start); const close = src.indexOf("\n];", open) > -1 && name === "COMMON" ? src.indexOf("\n];", open) + 3 : src.indexOf("\n};", open) + 3; return (0, eval)(`(${src.slice(open, name === "COMMON" ? close - 1 : close - 1)})`); };
const COMMON = grab("COMMON");
const BY_TYPE = grab("BY_TYPE");
const items = [...COMMON, ...Object.values(BY_TYPE).flat()].filter((item) => item.id !== "filler only").map((item) => ({ ...item, say: typeof item.say === "function" ? item.say(false) : item.say }));
const base = process.env.LLM_POOL_URL.replace(/\/+$/, "");
const token = readFileSync(process.env.LLM_POOL_TOKEN_FILE, "utf8").trim();
const empty = {};
async function sort(alias, text) {
  const began = performance.now();
  const response = await fetch(`${base}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-llm-pool-caller": "orbox-note-sort-bench" }, body: JSON.stringify({ model: alias, max_tokens: 1200, messages: [{ role: "system", content: SORT_SYSTEM }, { role: "user", content: sortPrompt(wordsToDigits(text), empty, null, null) }] }) });
  const data = await response.json();
  const ms = performance.now() - began;
  const raw = data.choices?.[0]?.message?.content ?? "";
  return { ms, sorted: raw ? parseSort(raw, wordsToDigits(text)) : null };
}
const pct = (list, p) => { const sorted = [...list].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]; };
for (const alias of aliases) {
  const times = []; const errors = [];
  for (let run = 1; run <= runs; run += 1) {
    const queue = [...items];
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const found = new Set(); let wrong = null;
        for (const text of item.say) {
          const { ms, sorted } = await sort(alias, text).catch(() => ({ ms: 99999, sorted: null }));
          times.push(ms);
          if (!sorted) { wrong = "no verdict"; continue; }
          if (sorted.kind === "dictation") for (const fact of sorted.facts) found.add(fact.section);
          if (sorted.kind === "dictation" && sorted.facts.some((fact) => !item.allowed.includes(fact.section) && !(item.say.length > 1))) wrong ??= "section outside";
          if (item.allowed.length === 0 && sorted.kind === "dictation" && sorted.facts.length) wrong ??= "fact for a question";
        }
        if (item.must.some((key) => !found.has(key))) wrong ??= "section missing";
        if (wrong) errors.push(`run ${run}: ${item.id}: ${wrong}`);
      }
    }));
  }
  console.log(`${alias.padEnd(8)} calls ${times.length}  p50 ${(pct(times, 0.5) / 1000).toFixed(2)}s  p95 ${(pct(times, 0.95) / 1000).toFixed(2)}s  max ${(Math.max(...times) / 1000).toFixed(2)}s  placement errors ${errors.length}/${items.length * runs}`);
  for (const line of errors) console.log(`   ${line}`);
}
