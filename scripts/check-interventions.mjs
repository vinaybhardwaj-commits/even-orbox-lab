#!/usr/bin/env node
// Checks derived/interventions.json of case packs against the contract (handover2/CONTRACT-interventions.md).
// Run: node scripts/check-interventions.mjs [<packDir> ...]   (default: the two public packs and the four demo-three packs)
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { GROUP_ENTRIES, LOG_PACKS, RECORD_ONLY, caseEndAbs, clockOf, itemInText, recordItems, totalsAt, unitInText } from "./build-interventions.mjs";

const root = process.cwd();
const staging = join(homedir(), "eta-data/orbox-staging/demo-three/cases");
const DEFAULT = [join(root, "public/cases/sim-lap-chole"), join(root, "public/cases/track-a"), ...["open-maxfac-hyled", "ot3-20261111-case1", "ot3-20261111-case2", "x7TDbyB4H9FOgRwUZDWl"].map((c) => join(staging, c))];
const UNITS = ["mg", "mcg", "ml", "units", "mcg_kg_min", "mg_h", "ml_h"];
const KEYS = new Set(["id", "t", "group", "entry", "name", "dose", "unit", "volume_ml", "units", "site", "text", "source", "ref"]);
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;

export function checkPack(dir) {
  const id = basename(resolve(dir));
  const bad = [];
  const file = join(dir, "derived", "interventions.json");
  if (!existsSync(file)) return { id, bad: ["derived/interventions.json missing"], items: [] };
  let items;
  try { items = JSON.parse(readFileSync(file, "utf8")); } catch { return { id, bad: ["not JSON"], items: [] }; }
  if (!Array.isArray(items)) return { id, bad: ["not an array"], items: [] };
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  const clk = clockOf(manifest);
  const lines = new Map();
  const tf = join(dir, "tracks", "transcript.jsonl");
  if (existsSync(tf)) for (const l of readFileSync(tf, "utf8").split("\n").filter(Boolean)) { const d = JSON.parse(l); lines.set(d.id, d); }
  const recWanted = recordItems(dir, meta, clk);
  const seen = new Set();
  let prev = -Infinity;
  const top = {};
  items.forEach((it, i) => {
    const at = `#${i + 1} ${it?.id ?? "?"}`;
    if (!it || typeof it !== "object") return bad.push(`${at}: not an object`);
    for (const k of Object.keys(it)) if (!KEYS.has(k)) bad.push(`${at}: unknown field ${k}`);
    if (typeof it.id !== "string" || !it.id) bad.push(`${at}: id missing`);
    else if (seen.has(it.id)) bad.push(`${at}: id repeated`); else seen.add(it.id);
    if (!GROUP_ENTRIES[it.group]) return bad.push(`${at}: group ${it.group}`);
    if (!GROUP_ENTRIES[it.group].includes(it.entry)) bad.push(`${at}: entry ${it.entry} not in group ${it.group}`);
    if (!["log", "chart", "record", "heard"].includes(it.source)) bad.push(`${at}: source ${it.source}`);
    if (typeof it.ref !== "string" && it.source !== "log") bad.push(`${at}: ref missing`);
    if (typeof it.t !== "string" || !ISO.test(it.t)) return bad.push(`${at}: t is not ISO 8601`);
    const ms = Date.parse(it.t);
    if (ms < clk.t0ms || ms > clk.endMs) bad.push(`${at}: t outside the case window`);
    if (ms < prev) bad.push(`${at}: not sorted by t`);
    prev = ms;
    for (const k of ["dose", "volume_ml", "units"]) if (it[k] != null && !(typeof it[k] === "number" && Number.isFinite(it[k]) && it[k] >= 0)) bad.push(`${at}: ${k} not a number`);
    if (it.unit != null && !UNITS.includes(it.unit)) bad.push(`${at}: unit ${it.unit} not in the vocabulary`);
    if (it.dose != null && it.unit == null && it.source !== "heard") bad.push(`${at}: dose without a unit`);
    if (it.group === "drug" && !it.name) bad.push(`${at}: drug without name`);
    if (it.group === "blood" && it.units == null) bad.push(`${at}: blood without units`);
    if (it.group === "fluid" && it.volume_ml == null) bad.push(`${at}: fluid without volume`);
    if (it.group === "loss" && it.volume_ml == null) bad.push(`${at}: loss without figure`);
    if (it.source === "heard") {
      const line = lines.get(it.ref);
      if (!line) bad.push(`${at}: heard line ${it.ref} not in transcript`);
      else {
        if (it.unit != null && !unitInText(it.unit, `${line.text_en ?? ""} ${line.text ?? ""}`)) bad.push(`${at}: unit not in its line`);
        if (!itemInText(it, `${line.text_en ?? ""} ${line.text ?? ""}`)) bad.push(`${at}: name or number not in its line`);
        if (clk.at(line.t_rel_ms) !== it.t) bad.push(`${at}: t is not the line time`);
      }
    }
    if (it.source === "record" && !recWanted.some((w) => w.ref === it.ref && w.group === it.group && w.entry === it.entry && w.volume_ml === it.volume_ml && w.units === it.units && w.t === it.t)) bad.push(`${at}: record item does not equal the record field ${it.ref}`);
    if (it.source === "log" && RECORD_ONLY.includes(id)) bad.push(`${at}: log item in a record-only pack`);
    if (it.source === "log" && !LOG_PACKS.includes(id)) bad.push(`${at}: log item in a pack that gets none`);
    if (it.group === "loss" && it.volume_ml != null) {
      if (it.volume_ml < (top[it.entry] ?? 0)) bad.push(`${at}: cumulative ${it.entry} falls`);
      top[it.entry] = Math.max(top[it.entry] ?? 0, it.volume_ml);
    }
  });
  // H8: what comes from the hospital OT note is written after the case: no such item before case end.
  const endAt = caseEndAbs(dir, clk);
  for (const it of items) if (it.source === "record" && !/^pac\./.test(it.ref ?? "") && Date.parse(it.t) < endAt) bad.push(`${it.id}: a record item of the OT note (${it.ref}) is before case end`);
  // H9: a pack that opens in surgery (no phase of induction before its start) has no induction, intubation or first antibiotic, and one technique item at its start.
  if (["sim-lap-chole", "track-a"].includes(id)) {
    for (const it of items) if (["induction_agent", "intubation", "antibiotic"].includes(it.entry) || (it.entry === "relaxant" && Date.parse(it.t) - clk.t0ms < 20 * 60000)) bad.push(`${it.id}: ${it.entry} in a pack that opens in surgery`);
    const technique = items.filter((it) => it.group === "technique");
    if (technique.length !== 1 || Date.parse(technique[0].t) !== clk.t0ms || !/before this record/i.test(technique[0].text ?? "")) bad.push("the pack needs one technique item at its start that says the anaesthetic began before this record");
  }
  for (const w of recWanted) if (!items.some((it) => it.source === "record" && it.ref === w.ref && it.group === w.group && it.entry === w.entry)) bad.push(`record field ${w.ref} has no item`);
  const counts = {};
  for (const it of items) counts[it.source] = (counts[it.source] ?? 0) + 1;
  return { id, bad, items, counts, totals: totalsAt(items, clk.endMs) };
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const dirs = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT;
  let fail = 0;
  for (const d of dirs) {
    const r = checkPack(d);
    const tot = r.totals ? Object.entries(r.totals).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length) && v !== 0).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join("+") : v}`).join(" ") : "";
    console.log(`${r.bad.length ? "FAIL" : "ok  "} ${r.id}: ${r.items.length} items ${JSON.stringify(r.counts ?? {})}${tot ? `\n       totals at case end: ${tot}` : ""}`);
    for (const b of r.bad) console.log(`       - ${b}`);
    fail += r.bad.length;
  }
  console.log(fail ? `${fail} problem(s)` : "all checks pass");
  process.exit(fail ? 1 : 0);
}
