#!/usr/bin/env node
// R-b check: the model request must hold no note text. Works on a copy of scripts/fixtures/note-marker-pack,
// where every note field (OT note, note agent, note seed, clip notes, progress notes, handoff) holds a marker string.
// Run: node scripts/check-no-note.mjs
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRequest, historyText, loadPackFacts } from "./caption-method.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MARKER = "NOTEMARK-7f3a91";
const tmp = mkdtempSync(join(tmpdir(), "no-note-"));
let failed = 0;
const ok = (c, m) => { console.log(`${c ? "ok  " : "FAIL"} ${m}`); if (!c) failed++; };
try {
  const pack = join(tmp, "pack");
  cpSync(join(HERE, "fixtures/note-marker-pack"), pack, { recursive: true });
  // 0. the fixture really has the marker in every note place (the test is not empty)
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const files = walk(pack);
  ok(files.every((f) => readFileSync(f, "utf8").includes(MARKER)), `fixture: marker present in all ${files.length} pack files`);
  const meta = JSON.parse(readFileSync(join(pack, "meta.json"), "utf8"));
  const noteFields = [meta.note, meta.record.ebl_source, ...Object.values(meta.record.ot_note).flat(), meta.record.course[0].text, meta.note_agent.sheet];
  ok(noteFields.every((v) => String(v).includes(MARKER)), `fixture: marker in ${noteFields.length} note fields of meta.json`);

  const facts = loadPackFacts(pack);
  const frames = [{ t: 0, b64: "AAAA" }, { t: 2, b64: "AAAA" }];
  for (const pass of ["captions", "claims"]) for (const withHistory of [true, false]) for (const stubOverride of [undefined, "Laparoscopic appendicectomy"]) {
    const req = buildRequest({ facts, pass, frames, windowSeconds: 4, partLabel: "", stubOverride, withHistory });
    const text = JSON.stringify(req);
    ok(!text.includes(MARKER) && !/NOTEMARK/i.test(text), `request ${pass} history=${withHistory} stub=${stubOverride ? "override" : "pack"}: no marker (${text.length} chars)`);
  }
  ok(!JSON.stringify(facts).includes(MARKER), "pack facts: no marker");
  // positive control: the allowed pre-anaesthetic facts do reach the request
  const h = historyText(facts);
  ok(h.includes("Hypertension") && h.includes("Amlodipine") && h.includes("Age 61, sex female"), "history block holds the pre-anaesthetic facts");
  ok(!/diagnosis: [^n]/i.test(h), "history block states no diagnosis the pack does not hold");
  // no note parameter on the builder
  const src = readFileSync(join(HERE, "caption-method.mjs"), "utf8");
  const sig = src.match(/export function buildRequest\(\{([^}]*)\}\)/)?.[1] ?? "";
  ok(sig && !/note/i.test(sig), `buildRequest parameters hold no note field (${sig.trim().replace(/\s+/g, " ")})`);
  const reads = [...src.matchAll(/join\(packDir,\s*"([^"]+)"\)/g)].map((m) => m[1]);
  ok(reads.every((r) => ["meta.json", "manifest.json"].includes(r)), `pack files the facts loader reads: ${reads.join(", ")}`);
} finally { rmSync(tmp, { recursive: true, force: true }); }
process.exit(failed ? 1 : 0);
