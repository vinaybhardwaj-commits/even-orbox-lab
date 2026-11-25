// Bundles the app's own `cleanEntry` (src/lib/anaes-record/model.ts) into dist/vendor/app-model.js, so the gateway applies the app's cleaning rules by running them, not by copying them.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const repo = fileURLToPath(new URL("../../src/", import.meta.url));
await build({
  entryPoints: [`${repo}lib/anaes-record/model.ts`],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: `${root}dist/vendor/app-model.js`,
  alias: { "@": repo },
  logLevel: "warning",
});
