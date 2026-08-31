import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(process.cwd(), "public/cases");
const save = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};
const saveLines = (path, rows) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
};
const phase = (id, label, t_start, t_end) => ({ id, label, t_start, t_end });
const event = (id, t_start, t_end, kind, label, note) => ({ id, t_start, t_end, kind, label, note });
const clip = (id, title, t_start, t_end, source, note, media_filename) => ({
  id, title, t_start, t_end, source, note,
  ...(media_filename ? { media_filename } : {}),
});
const sentence = (id, t_start, t_end, text) => ({ id, t_start, t_end, text });
const watch = (id, priority, title, detail, source) => ({ id, priority, title, detail, source });
const utterance = (id, t_rel_ms, role, text) => ({ id, t_rel_ms, role, text, source: "plaud", presented_as: "Even Scribe" });

function physio(path, duration, dips = [], tempStart = 36.7, tempEnd = 36.3) {
  mkdirSync(dirname(path), { recursive: true });
  const rows = ["t_rel_ms,hr,abp_sys,abp_dia,spo2,etco2,temp"];
  for (let s = 0; s <= duration; s += 1) {
    let hr = 68 + 2 * Math.sin(s / 43);
    let sys = 112 + 4 * Math.sin(s / 31);
    let dia = 67 + 3 * Math.sin(s / 37);
    for (const [center, width, drop] of dips) {
      const factor = Math.max(0, 1 - Math.abs(s - center) / width);
      sys -= drop * factor;
      dia -= drop * 0.58 * factor;
      hr += 7 * factor;
    }
    const temp = tempStart + ((tempEnd - tempStart) * s) / duration;
    rows.push(`${s * 1000},${Math.round(hr)},${Math.round(sys)},${Math.round(dia)},99,${(34 + 1.2 * Math.sin(s / 50)).toFixed(1)},${temp.toFixed(1)}`);
  }
  writeFileSync(path, `${rows.join("\n")}\n`);
}

function makePack(id, data) {
  const base = join(root, id);
  save(join(base, "manifest.json"), data.manifest);
  save(join(base, "meta.json"), data.meta);
  physio(join(base, "tracks/physio.csv"), data.duration, data.dips, data.tempStart, data.tempEnd);
  if (data.transcript) saveLines(join(base, "tracks/transcript.jsonl"), data.transcript);
  if (data.devices) saveLines(join(base, "tracks/devices.jsonl"), data.devices);
  if (data.environment) saveLines(join(base, "tracks/environment.jsonl"), data.environment);
  for (const name of ["phases", "events", "clips", "timeline", "watchlist", "handoff"]) {
    save(join(base, `derived/${name}.json`), data[name]);
  }
  mkdirSync(join(base, "derived"), { recursive: true });
  writeFileSync(join(base, "derived/family_summary.md"), `${data.family}\n`);
}

makePack("sim-lap-chole", {
  duration: 4050,
  dips: [[1860, 90, 24]],
  manifest: {
    case_id: "sim-lap-chole",
    clock: { t0: "2026-09-18T08:02:00+01:00", duration_ms: 4050000 },
    flag: "simulated",
    procedure: "Laparoscopic cholecystectomy",
    sources: ["physio", "transcript", "devices", "environment", "field-media-drop", "simulated-roof-room"],
    offsets: { physio: 0, transcript: 0, environment: 0 },
  },
  meta: {
    case_label: "SIM lap chole",
    banner: "SIMULATED",
    procedure: "Laparoscopic cholecystectomy",
    date: "18 Sep 2026",
    start: "08:02",
    end: "09:09",
    patient: "PSEUDO-LC-041",
    asa: "ASA 2",
    team: [{ role: "S1", name: "Simulation faculty" }, { role: "S2", name: "Simulation faculty" }],
    ebl: "25 mL",
    neuro: "No new finding documented",
    drain: "RT drain in situ",
    medications: ["Cefazolin"],
  },
  phases: [
    phase("lc-p1", "Early field · adhesiolysis", 0, 150000),
    phase("lc-p2", "Dissection", 150000, 1680000),
    phase("lc-p3", "Gallbladder off liver bed", 1680000, 1920000),
    phase("lc-p4", "Stump suture", 2340000, 2760000),
    phase("lc-p5", "Empty bed · extraction", 3240000, 3690000),
    phase("lc-p6", "Closure & handover", 3690000, 4050000),
  ],
  events: [
    event("lc-timeout", 90000, 120000, "process", "Timeout documented", "The de-identified note records timeout completion."),
    event("lc-adhesions", 0, 150000, "field", "Dense adhesions", "Dense adhesions are present in the early-field span."),
    event("lc-off-bed", 1680000, 1920000, "field", "Gallbladder off liver bed", "The gallbladder is dissected off the liver bed in this span."),
    event("lc-cvs-undocumented", 1920000, 1921000, "documentation", "CVS not documented", "Critical View of Safety criteria C1, C2 and C3 were not documented in the supplied note."),
    event("lc-hypo", 1800000, 1920000, "physio", "Transient hypotension", "MAP fell below 65 briefly and recovered after anaesthetic adjustment."),
    event("lc-stump-suture", 2340000, 2760000, "field", "Cystic stump sutured", "The cystic stump was ligated with suture, not clips."),
    event("lc-empty-bed", 3240000, 3690000, "field", "Empty liver bed and specimen out", "The late-field span shows the empty liver bed after gallbladder removal."),
    event("lc-drain", 3540000, 3900000, "device", "RT drain in situ", "A right-sided drain is documented in situ at handover."),
    event("lc-door-1", 820000, 821000, "door", "Door · entry", "Cyan cap entered while wound open."),
    event("lc-door-2", 1120000, 1121000, "door", "Door · exit", "White cap exited while wound open."),
    event("lc-door-3", 1330000, 1331000, "door", "Door · entry", "Green cap entered while wound open."),
    event("lc-swap-1", 1660000, 1661000, "swap", "Sterile position swap", "Cyan and amber caps swapped operator-side positions while wound open."),
    event("lc-door-4", 1790000, 1791000, "door", "Door · exit", "Green cap exited while wound open."),
    event("lc-door-5", 2050000, 2051000, "door", "Door · entry", "Violet cap entered while wound open."),
    event("lc-swap-2", 2310000, 2311000, "swap", "Sterile position swap", "Amber and violet caps exchanged assistant-side positions while wound open."),
    event("lc-door-6", 2480000, 2481000, "door", "Door · exit", "Violet cap exited while wound open."),
    event("lc-close", 3690000, 4050000, "phase", "Closure", "Counts were correct; ports were closed and the wound-open interval ended."),
  ],
  clips: [
    clip("lc-early-field", "Dense adhesions · early field", 0, 150000, "lap", "Early field with dense adhesions.", "00-early-field.mp4"),
    clip("lc-gb-off-bed", "Gallbladder off liver bed", 1680000, 1920000, "lap", "Gallbladder dissection off the liver bed.", "01-gb-off-bed.mp4"),
    clip("lc-stump-suture", "Cystic stump sutured · not clipped", 2340000, 2760000, "lap", "The cystic stump is ligated with suture rather than clips.", "02-stump-suture.mp4"),
    clip("lc-empty-bed-out", "Empty liver bed · specimen out", 3240000, 3690000, "lap", "Late field after gallbladder removal; RT drain documented at handover.", "03-empty-bed-out.mp4"),
  ],
  timeline: [
    sentence("lc-t1", 0, 150000, "Dense adhesions are visible in the early-field span."),
    sentence("lc-t2", 1680000, 1920000, "The gallbladder was dissected off the liver bed; CVS criteria were not documented."),
    sentence("lc-t3", 2340000, 2760000, "The cystic stump was ligated with suture, not clips."),
    sentence("lc-t4", 3240000, 3690000, "The late-field span shows the empty liver bed after gallbladder removal."),
    sentence("lc-t5", 3540000, 3900000, "A right-sided drain was documented in situ at handover."),
  ],
  watchlist: [
    watch("lc-w-adhesions", 1, "Dense adhesions", "Dense adhesions in the early field. Review the retained span.", "lc-early-field"),
    watch("lc-w-off-bed", 2, "Gallbladder off liver bed", "Dissection off the liver bed is retained at T+28:00.", "lc-gb-off-bed"),
    watch("lc-w-stump", 3, "Cystic stump sutured", "Stump ligated with suture, not clips. CVS criteria were not documented.", "lc-stump-suture"),
    watch("lc-w-drain", 4, "RT drain", "Right-sided drain documented in situ at handover.", "lc-empty-bed-out"),
  ],
  handoff: {
    summary: "Pseudonymized laparoscopic field drop when present. Dense adhesions; gallbladder off liver bed; cystic stump sutured rather than clipped; RT drain in situ.",
    actions: ["Observe RT drain and wounds", "Routine pain and nausea observations", "CVS criteria were not documented; do not infer them from the film"],
  },
  transcript: [
    utterance("lctx1", 60000, "S1", "Dense adhesions here. Continue careful dissection."),
    utterance("lctx2", 1700000, "S1", "Gallbladder is coming off the liver bed."),
    utterance("lctx3", 1810000, "S2", "MAP is sixty-three."),
    utterance("lctx4", 1900000, "S2", "MAP recovered to seventy-one."),
    utterance("lctx5", 2420000, "S1", "We will ligate the cystic stump with suture."),
    utterance("lctx6", 2630000, "S1", "Stump suture is secure."),
    utterance("lctx7", 3400000, "S1", "Gallbladder is out. Liver bed is empty."),
    utterance("lctx8", 3600000, "S2", "Right drain is in situ."),
  ],
  devices: [{ t_rel_ms: 1810000, device: "Mindray", event: "MAP below 65" }, { t_rel_ms: 1900000, device: "Mindray", event: "MAP recovered" }, { t_rel_ms: 3600000, device: "drain", event: "RT drain documented" }],
  environment: [
    { t_rel_ms: 920000, event: "door_entry", cap: "cyan" },
    { t_rel_ms: 1120000, event: "door_exit", cap: "white" },
    { t_rel_ms: 1330000, event: "door_entry", cap: "green" },
    { t_rel_ms: 1660000, event: "position_swap", caps: ["cyan", "amber"] },
    { t_rel_ms: 1790000, event: "door_exit", cap: "green" },
    { t_rel_ms: 2050000, event: "door_entry", cap: "violet" },
    { t_rel_ms: 2310000, event: "position_swap", caps: ["amber", "violet"] },
    { t_rel_ms: 2480000, event: "door_exit", cap: "violet" },
  ],
  family: "The gallbladder was removed using keyhole surgery. The operation note records difficult adhesions, suture closure of the cystic stump and a right-sided drain for postoperative observation.",
});

makePack("track-a", {
  duration: 5400,
  dips: [[2580, 150, 27]],
  tempStart: 36.5,
  tempEnd: 35.8,
  manifest: { case_id: "track-a", clock: { t0: "2026-08-18T08:12:00Z", duration_ms: 5400000 }, flag: "pseudonymized", procedure: "Monitor export", sources: ["physio"], offsets: { physio: 0 } },
  meta: { case_label: "Track A monitor export", banner: "PSEUDONYMIZED · Mindray", procedure: "Physio-only monitor export", date: "18 Aug 2026", start: "08:12", end: "09:42", patient: "PX-71A", asa: "Not in this pack", team: [], ebl: "Not in this pack", neuro: "Not in this pack", drain: "Not in this pack", medications: [] },
  phases: [phase("ta-p", "Monitor capture", 0, 5400000)],
  events: [event("ta-hypo", 2460000, 2700000, "physio", "Rule-derived hypotension", "ABP-derived MAP below 65 for 4 minutes."), event("ta-cold", 4200000, 5400000, "physio", "Rule-derived hypothermia", "Temperature below 36.0 °C.")],
  clips: [clip("ta-clip", "Rule: MAP below 65", 2460000, 2700000, "physio", "Detected from monitor values only.")],
  timeline: [sentence("ta-tl", 2460000, 2700000, "Monitor values meet the configured sustained hypotension rule.")],
  watchlist: [watch("ta-w1", 1, "Rule: sustained hypotension", "ABP-derived MAP below 65 for 4 minutes.", "ta-hypo"), watch("ta-w2", 2, "Rule: temperature <36.0 °C", "Monitor export reached 35.8 °C.", "ta-cold")],
  handoff: { summary: "Monitor values only; no clinical handoff document in this pack.", actions: ["Review sustained hypotension span", "Review temperature trend"] },
  family: "No family summary is available in this monitor-only pack.",
});

save(join(root, "index.json"), { cases: ["sim-lap-chole", "track-a"] });
