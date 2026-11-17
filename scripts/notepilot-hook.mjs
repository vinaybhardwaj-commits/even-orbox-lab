// Preload for build-captions.mjs (node --import): logs one line per model request with the character count and sha256 of the
// text part of the prompt (system + text blocks; images are counted, not hashed). Proves what text went out. Reads no other file.
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
const LOG = process.env.NOTEPILOT_PROMPT_LOG;
const orig = cp.spawnSync;
cp.spawnSync = function (cmd, args, opts) {
  try {
    if (LOG && Array.isArray(args) && String(args[0] ?? "").endsWith("bedrock_converse.py") && opts?.input) {
      const r = JSON.parse(opts.input);
      const texts = [r.system ?? "", ...(r.content ?? []).filter((c) => c.text != null).map((c) => c.text)];
      const txt = texts.join("\n");
      const images = (r.content ?? []).filter((c) => c.image_b64 != null).length;
      appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), chars: txt.length, sha256: createHash("sha256").update(txt).digest("hex"), images, model: r.model_id }) + "\n");
    }
  } catch { /* logging must never stop a run */ }
  return orig.call(this, cmd, args, opts);
};
syncBuiltinESMExports();
