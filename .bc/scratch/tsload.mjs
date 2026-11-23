// Loads a pure TS module by transpiling it with the project's typescript (no imports allowed in the module).
import ts from "/home/eta/wt/demo-v2p1/node_modules/typescript/lib/typescript.js";
import fs from "node:fs";
export async function load(path) {
  const out = ts.transpileModule(fs.readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const tmp = `/tmp/tsload-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`;
  fs.writeFileSync(tmp, out);
  const mod = await import(tmp);
  fs.unlinkSync(tmp);
  return mod;
}
