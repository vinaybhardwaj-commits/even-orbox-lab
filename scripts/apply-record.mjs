#!/usr/bin/env node
// Writes facts pulled from the hospital record into a COPY of the packs: meta.record = the case's object, plus a "records" list in
// PROVENANCE.json (field, value, source, kind "record", date). meta.fill is not touched.
// Usage: node scripts/apply-record.mjs <cases-dir> <facts.json | inline json> [--date YYYY-MM-DD]
//   facts: { "<case folder id>": { "age_years": 50, "asa": 3, "asa_source": "PAC, ...", "ebl_ml": 1800, "ebl_source": "OT note, ...", ... }, ... }
// The old meta.json is kept as meta.json.before-record (the first one is kept on a re-run). Nothing is deleted; files are replaced by
// rename, so a hard-linked copy never changes its source.
import { existsSync, readFileSync, renameSync, copyFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const dateAt = args.indexOf("--date");
const date = dateAt >= 0 ? args.splice(dateAt, 2)[1] : new Date().toISOString().slice(0, 10);
const [dirArg, factsArg] = args;
if (!dirArg || !factsArg) { console.error("usage: apply-record.mjs <cases-dir> <facts.json|inline json> [--date YYYY-MM-DD]"); process.exit(2); }
const dir = resolve(dirArg);
const facts = JSON.parse(existsSync(factsArg) ? readFileSync(factsArg, "utf8") : factsArg);

const writeAtomic = (path, text) => { const tmp = `${path}.tmp-${process.pid}`; writeFileSync(tmp, text); renameSync(tmp, path); };

for (const [id, record] of Object.entries(facts)) {
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error(`${id}: record must be an object`);
  const folder = join(dir, id);
  const metaPath = join(folder, "meta.json");
  if (!existsSync(metaPath)) { console.error(`skip ${id}: no meta.json`); process.exitCode = 1; continue; }
  if (!existsSync(`${metaPath}.before-record`)) copyFileSync(metaPath, `${metaPath}.before-record`);
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  meta.record = record;
  writeAtomic(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

  const provPath = join(folder, "PROVENANCE.json");
  const prov = existsSync(provPath) ? JSON.parse(readFileSync(provPath, "utf8")) : {};
  prov.records = Object.entries(record)
    .filter(([key]) => !key.endsWith("_source"))
    .map(([key, value]) => ({ field: `record.${key}`, value, source: record[`${key}_source`] ?? "hospital record", kind: "record", date }));
  writeAtomic(provPath, `${JSON.stringify(prov, null, 2)}\n`);
  console.log(`${id}: record ${Object.keys(record).join(", ")}`);
}
