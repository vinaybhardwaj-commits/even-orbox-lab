// Bundles the app's own `cleanEntry` (src/lib/anaes-record/model.ts) into dist/vendor/app-model.js, so the gateway applies the app's cleaning rules by running them, not by copying them.
// The rule for late entries (src/lib/knob/late-rule.ts) is in the same bundle: only the stand-in app of the tests uses it.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const repo = fileURLToPath(new URL("../../src/", import.meta.url));
await build({
  stdin: { contents: 'export * from "./lib/anaes-record/model.ts"; export * from "./lib/knob/late-rule.ts";', resolveDir: repo, loader: "ts" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: `${root}dist/vendor/app-model.js`,
  alias: { "@": repo },
  logLevel: "warning",
});
