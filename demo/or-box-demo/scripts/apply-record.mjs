#!/usr/bin/env node
// Writes facts pulled from the hospital record into a COPY of the packs: meta.record = the case's object, plus a "records" list in
// PROVENANCE.json (field, value, source, kind, date). meta.fill is not touched.
// Record contract v2: facts MERGE into the record the pack already holds. Objects merge key by key, the new value wins; a null or empty
// new value never replaces a held one; the course lists join (same at+kind+name+text is one entry) and stay in time order; other lists
// are replaced by the new list. Nothing the pack holds is dropped. PROVENANCE gets one entry per leaf field (record.pac.asa,
// record.ot_note.ebl_ml, record.course[<at>]); entries of earlier runs for other fields are kept, the same field is replaced.
// Usage: node scripts/apply-record.mjs <cases-dir> <facts.json | inline json> [--date YYYY-MM-DD] [--kind record|generated]
//   --kind generated marks the entries as made for the pack (the default, record, means from the hospital record).
//   facts: { "<case folder id>": { "age_years": 50, "asa": 3, "asa_source": "PAC, ...", "ebl_ml": 1800, "ebl_source": "OT note, ...", ... }, ... }
// The old meta.json is kept as meta.json.before-record (the first one is kept on a re-run). Nothing is deleted; files are replaced by
// rename, so a hard-linked copy never changes its source.
import { existsSync, readFileSync, renameSync, copyFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const dateAt = args.indexOf("--date");
const date = dateAt >= 0 ? args.splice(dateAt, 2)[1] : new Date().toISOString().slice(0, 10);
const kindAt = args.indexOf("--kind");
const kind = kindAt >= 0 ? args.splice(kindAt, 2)[1] : "record";
if (!["record", "generated"].includes(kind)) { console.error("--kind must be record or generated"); process.exit(2); }
const [dirArg, factsArg] = args;
if (!dirArg || !factsArg) { console.error("usage: apply-record.mjs <cases-dir> <facts.json|inline json> [--date YYYY-MM-DD]"); process.exit(2); }
const dir = resolve(dirArg);
const facts = JSON.parse(existsSync(factsArg) ? readFileSync(factsArg, "utf8") : factsArg);

const empty = (v) => v === null || v === undefined || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
const plain = (v) => v && typeof v === "object" && !Array.isArray(v);
const courseKey = (e) => JSON.stringify([e.at, e.kind, e.name ?? null, e.text ?? null]);
function mergeRecord(held, fresh) {
  const out = { ...held };
  for (const [key, value] of Object.entries(fresh)) {
    if (empty(value)) { if (value === null && !(key in out) && key === "discharged_at") out[key] = null; continue; }
    if (key === "course" && Array.isArray(value)) {
      const byKey = new Map((Array.isArray(out.course) ? out.course : []).map((e) => [courseKey(e), e]));
      for (const e of value) byKey.set(courseKey(e), { ...(byKey.get(courseKey(e)) ?? {}), ...e });
      out.course = [...byKey.values()].sort((a, b) => new Date(a.at) - new Date(b.at));
    } else if (plain(value) && plain(out[key])) out[key] = mergeRecord(out[key], value);
    else if (plain(value)) out[key] = mergeRecord({}, value);
    else out[key] = value;
  }
  return out;
}
/** Leaf fields of a record as provenance rows. A nested object's "source" (or a flat key's "<key>_source") is the source of its leaves. */
function leaves(record, source, prefix = "record") {
  const rows = [];
  for (const [key, value] of Object.entries(record)) {
    if (empty(value) && value !== null) continue;
    if (key.endsWith("_source") || (key === "source" && prefix !== "record")) continue;
    const field = `${prefix}.${key}`;
    if (key === "course" && Array.isArray(value)) { for (const e of value) rows.push({ field: `record.course[${e.at}]`, value: { kind: e.kind }, source: source }); continue; }
    if (key === "raw" && plain(value)) { for (const [form, o] of Object.entries(value)) for (const code of Object.keys(o)) rows.push({ field: `record.raw.${form}.${code}`, value: o[code], source }); continue; }
    if (plain(value) && !["after", "baseline"].includes(key)) { rows.push(...leaves(value, typeof value.source === "string" ? value.source : source, field)); continue; }
    rows.push({ field, value, source: [`${key}_source`, `${key.split("_")[0]}_source`].map((k) => record[k]).find((v) => typeof v === "string") ?? source });
  }
  return rows;
}

const writeAtomic = (path, text) => { const tmp = `${path}.tmp-${process.pid}`; writeFileSync(tmp, text); renameSync(tmp, path); };

for (const [id, record] of Object.entries(facts)) {
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error(`${id}: record must be an object`);
  const folder = join(dir, id);
  const metaPath = join(folder, "meta.json");
  if (!existsSync(metaPath)) { console.error(`skip ${id}: no meta.json`); process.exitCode = 1; continue; }
  if (!existsSync(`${metaPath}.before-record`)) copyFileSync(metaPath, `${metaPath}.before-record`);
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  meta.record = mergeRecord(meta.record ?? {}, record);
  writeAtomic(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

  const provPath = join(folder, "PROVENANCE.json");
  const prov = existsSync(provPath) ? JSON.parse(readFileSync(provPath, "utf8")) : {};
  const made = leaves(record, kind === "generated" ? "generated for this pack" : "hospital record").map((r) => ({ ...r, kind: "record", date, ...(kind === "generated" ? { kind: "generated" } : {}) }));
  const replaced = new Set(made.map((r) => r.field));
  prov.records = [...(prov.records ?? []).filter((r) => !replaced.has(r.field)), ...made];
  writeAtomic(provPath, `${JSON.stringify(prov, null, 2)}\n`);
  console.log(`${id}: ${kind} ${Object.keys(record).join(", ")}`);
}
