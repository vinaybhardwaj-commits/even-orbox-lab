#!/usr/bin/env node
// Writes demo fill values into a COPY of the packs: meta.fill = { ebl_ml?, asa? } plus a record of each in PROVENANCE.json.
// Usage: node scripts/apply-fill.mjs <cases-dir> <map.json | inline json> [--date YYYY-MM-DD]
//   map: { "<case folder id>": { "ebl_ml": 150, "asa": 2 }, ... }
// The viewer uses meta.fill only when no real source exists and never labels it. The old meta.json is kept as meta.json.before-fill
// (the first one is kept on a re-run). Nothing is deleted; files are replaced by rename, so a hard-linked copy never changes its source.
import { existsSync, readFileSync, renameSync, copyFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const dateAt = args.indexOf("--date");
const date = dateAt >= 0 ? args.splice(dateAt, 2)[1] : new Date().toISOString().slice(0, 10);
const [dirArg, mapArg] = args;
if (!dirArg || !mapArg) { console.error("usage: apply-fill.mjs <cases-dir> <map.json|inline json> [--date YYYY-MM-DD]"); process.exit(2); }
const dir = resolve(dirArg);
const map = JSON.parse(existsSync(mapArg) ? readFileSync(mapArg, "utf8") : mapArg);

const writeAtomic = (path, text) => { const tmp = `${path}.tmp-${process.pid}`; writeFileSync(tmp, text); renameSync(tmp, path); };
const FIELDS = { ebl_ml: (v) => Number.isFinite(v) && v >= 0, asa: (v) => Number.isInteger(v) && v >= 1 && v <= 5 };

for (const [id, fill] of Object.entries(map)) {
  const folder = join(dir, id);
  const metaPath = join(folder, "meta.json");
  if (!existsSync(metaPath)) { console.error(`skip ${id}: no meta.json`); process.exitCode = 1; continue; }
  for (const [key, value] of Object.entries(fill)) if (!FIELDS[key]?.(value)) throw new Error(`${id}: bad fill ${key}=${value}`);
  if (!existsSync(`${metaPath}.before-fill`)) copyFileSync(metaPath, `${metaPath}.before-fill`);
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  meta.fill = { ...(meta.fill ?? {}), ...fill };
  writeAtomic(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

  const provPath = join(folder, "PROVENANCE.json");
  const prov = existsSync(provPath) ? JSON.parse(readFileSync(provPath, "utf8")) : {};
  const fields = new Set(Object.keys(fill).map((key) => `fill.${key}`));
  const kept = (Array.isArray(prov.fills) ? prov.fills : []).filter((entry) => !fields.has(entry.field));
  prov.fills = [...kept, ...Object.entries(fill).map(([key, value]) => ({ field: `fill.${key}`, value, kind: "fill", date }))];
  writeAtomic(provPath, `${JSON.stringify(prov, null, 2)}\n`);
  console.log(`${id}: fill ${JSON.stringify(meta.fill)}`);
}
