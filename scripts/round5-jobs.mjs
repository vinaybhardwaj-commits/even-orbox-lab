#!/usr/bin/env node
// Writes round5/jobs/<case>.jsonl: the exact prompt (system, user text, 12 frame paths and labels) every non-API reader gets. No note text.
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { R5, CASES, allWindows, SYSTEM, userText, promptHash, picks, wid, listFor } from "./round5-lib.mjs";
const dir = join(R5, "jobs"); mkdirSync(dir, { recursive: true }); const P = picks();
for (const c of CASES) {
  const W = allWindows(c).sort((a, b) => Number(P.has(wid(c, b.idx))) - Number(P.has(wid(c, a.idx))) || a.idx - b.idx);
  writeFileSync(join(dir, `${c}.jsonl`), W.map((w) => JSON.stringify({ window: wid(c, w.idx), case: c, idx: w.idx, pick: P.has(wid(c, w.idx)), system: SYSTEM, user_text: userText(c), frames: w.frames, labels: w.ts.map((t) => `t=${t - w.t_from} s`), prompt_hash: promptHash(c) })).join("\n") + "\n");
  writeFileSync(join(dir, `${c}-listmap.json`), JSON.stringify(listFor(c).map((s) => ({ lid: s.lid, real: s.real, kind: s.kind, name: s.name })), null, 1) + "\n");
  console.log(c, W.length);
}
