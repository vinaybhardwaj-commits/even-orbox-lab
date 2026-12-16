#!/usr/bin/env node
// Builds the private open-field case pack from a film-only read (markdown).
// Usage: node scripts/build-open-pack.mjs [read.md] [out-dir]
// Writes only manifest/meta/derived/tracks/captions/VALIDATION. It never touches media/.
// Nothing here is committed: the output lives outside the repo.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const source = process.argv[2] ?? join(homedir(), "ref/orbox-open/V_20220815_143713-gemini-open-read.md");
const out = process.argv[3] ?? join(homedir(), "eta-data/orbox-private-cases/open-maxfac-hyled");
const NIP = "Not in this pack";
const DURATION_MS = (34 * 60 + 16) * 1000;

const clock = (text) => {
  const [m, s] = text.split(":").map(Number);
  return (m * 60 + s) * 1000;
};
const save = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
};

const md = readFileSync(source, "utf8");
const procedure = /^Procedure type:\s*(.+)$/m.exec(md)?.[1]?.trim() ?? NIP;
const phases = [...md.matchAll(/^- (\d\d:\d\d)[–-](\d\d:\d\d) (.+?) \((high|med|low)\)(?:: (.+))?$/gm)].map((m, i) => ({
  id: `ph-${String(i + 1).padStart(2, "0")}`,
  t_start: clock(m[1]),
  t_end: clock(m[2]),
  title: m[3].trim(),
  confidence: m[4],
  description: (m[5] ?? m[3]).trim(),
}));
if (phases.length !== 18) throw new Error(`expected 18 phases, found ${phases.length}`);

const clips = [
  ["00-drill-irrigation", "Drill and irrigation", "07:52", "08:42"],
  ["01-intraoral-dissection", "Intraoral dissection", "12:10", "13:10"],
  ["02-haemostatic-packing", "Haemostatic packing", "19:35", "20:05"],
  ["03-mucosal-closure", "Mucosal closure", "32:01", "33:01"],
].map(([id, title, a, b]) => ({
  id,
  title,
  t_start: clock(a),
  t_end: clock(b),
  source: "field-media-drop",
  note: `Open-field film, ${a}–${b} of the tape.`,
  media_filename: `${id}.mp4`,
}));

const captions = {
  caseId: "open-maxfac-hyled",
  source: "film-only read",
  model: "Gemini 3.8 Flash",
  clips: clips.map((clip) => ({
    id: clip.id,
    file: clip.media_filename,
    captions: phases.flatMap((phase) => {
      const start = Math.max(phase.t_start, clip.t_start);
      const end = Math.min(phase.t_end, clip.t_end);
      return end > start
        ? [{ t_start_s: (start - clip.t_start) / 1000, t_end_s: (end - clip.t_start) / 1000, text: phase.description }]
        : [];
    }),
  })),
};

save(join(out, "manifest.json"), {
  case_id: "open-maxfac-hyled",
  clock: { t0: NIP, duration_ms: DURATION_MS },
  flag: "real",
  procedure,
  sources: ["field-media-drop"],
  offsets: {},
  contract: "1.2",
  video: { kind: "open", label: "Open field · light camera", camera: "Mindray HyLED" },
  overlays: [],
});
save(join(out, "meta.json"), {
  case_label: "Open facial repair · HyLED light camera",
  banner: "CASE PACKAGE",
  procedure,
  date: NIP,
  start: NIP,
  end: NIP,
  patient: "open-maxfac-hyled",
  asa: NIP,
  team: [{ role: NIP }],
  ebl: NIP,
  neuro: NIP,
  drain: NIP,
  medications: [NIP],
});
save(join(out, "derived/phases.json"), phases.map((p) => ({ id: p.id, label: p.title, t_start: p.t_start, t_end: p.t_end })));
save(join(out, "derived/events.json"), phases.map((p, i) => ({
  id: `ev-${String(i + 1).padStart(2, "0")}`,
  t_start: p.t_start,
  t_end: p.t_end,
  kind: "field",
  label: p.title,
  note: p.description,
})));
save(join(out, "derived/timeline.json"), phases.map((p, i) => ({
  id: `tl-${String(i + 1).padStart(2, "0")}`,
  t_start: p.t_start,
  t_end: p.t_end,
  text: p.description.replace(/\.?$/, "."),
})));
save(join(out, "derived/clips.json"), clips);
save(join(out, "derived/watchlist.json"), []);
save(join(out, "derived/handoff.json"), { summary: NIP, actions: [] });
// captions.json is written by scripts/build-captions.mjs from the film frames; this script writes the phase-based placeholder only when none exists.
if (!existsSync(join(out, "captions.json"))) save(join(out, "captions.json"), captions);
save(join(out, "tracks/physio.csv"), "t_rel_ms,hr,abp_sys,abp_dia,spo2,etco2,temp,nibp_sys,nibp_dia,nibp_map,rr\n");

const cueCount = captions.clips.map((c) => `${c.id}: ${c.captions.length}`).join(", ");
save(join(out, "VALIDATION.md"), `# VALIDATION open-maxfac-hyled (contract 1.2)

Built by scripts/build-open-pack.mjs from a film-only read (${phases.length} phases, tape length 34:16). Draft, not for signature.

- phases.json / events.json / timeline.json: ${phases.length} rows each (events are kind "field", one per phase)
- clips.json: ${clips.length} clips; media is expected in media/field/ and is not written by this script
- captions.json: model "Gemini 3.8 Flash"; cues per clip: ${cueCount}
- physio.csv: header only; watchlist []; handoff "${NIP}"
- meta: everything not in the read is "${NIP}"

## Obstructed spans
No kind "obstructed" events were written. No real obstruction spans were supplied; the read only says
"intermittent head occlusions obscure the field at times". The FIELD VIEW lane therefore does not appear
for this pack until real spans are added to derived/events.json.
`);
console.log(`built ${out}: ${phases.length} phases, ${clips.length} clips`);
