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
const clip = (id, title, t_start, t_end, source, note) => ({ id, title, t_start, t_end, source, note });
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
  duration: 4500,
  dips: [[2130, 100, 25]],
  manifest: {
    case_id: "sim-lap-chole",
    clock: { t0: "2026-09-18T08:02:00+01:00", duration_ms: 4500000 },
    flag: "simulated",
    procedure: "Laparoscopic cholecystectomy",
    sources: ["physio", "transcript", "devices", "environment", "simulated-lap-field", "simulated-roof-room"],
    offsets: { physio: 0, transcript: 0, environment: 0 },
  },
  meta: {
    case_label: "SIM lap chole",
    banner: "SIMULATED",
    procedure: "Laparoscopic cholecystectomy",
    date: "18 Sep 2026",
    start: "08:02",
    end: "09:17",
    patient: "SIM-LC-041",
    asa: "ASA 2",
    team: [{ role: "S1", name: "Simulation faculty" }, { role: "S2", name: "Simulation faculty" }],
    ebl: "25 mL",
    neuro: "No new finding documented",
    drain: "None",
    medications: ["Cefazolin"],
  },
  phases: [
    phase("lc-p1", "Set-up & timeout", 0, 600000),
    phase("lc-p2", "Access", 600000, 1080000),
    phase("lc-p3", "Wound open · dissection", 1080000, 2760000),
    phase("lc-p4", "Separation & retrieval", 2760000, 3600000),
    phase("lc-p5", "Closure & handover", 3600000, 4500000),
  ],
  events: [
    event("lc-timeout", 300000, 360000, "process", "Timeout completed", "Team confirmed patient, procedure, antibiotics, imaging and equipment before incision."),
    event("lc-door-1", 920000, 921000, "door", "Door · entry", "Cyan cap entered before wound-open phase."),
    event("lc-door-2", 1120000, 1121000, "door", "Door · exit", "White cap exited after access; wound open."),
    event("lc-structure-duct", 1200000, 1500000, "structure", "Cystic duct identified", "Simulated structure overlay marks the cystic duct."),
    event("lc-door-3", 1330000, 1331000, "door", "Door · entry", "Green cap entered while wound open."),
    event("lc-structure-artery", 1380000, 1680000, "structure", "Cystic artery identified", "Simulated structure overlay marks the cystic artery."),
    event("lc-structure-cbd", 1500000, 1860000, "structure", "CBD boundary identified", "Simulated overlay marks the common bile duct boundary as a no-cut reference."),
    event("lc-calot", 1560000, 1920000, "structure", "Calot’s triangle exposed", "Simulated overlay marks the hepatocystic triangle during dissection."),
    event("lc-swap-1", 1660000, 1661000, "swap", "Sterile position swap", "Cyan and amber caps swapped operator-side positions while wound open."),
    event("lc-door-4", 1790000, 1791000, "door", "Door · exit", "Green cap exited while wound open."),
    event("lc-cvs", 1860000, 2040000, "cvs", "Critical view of safety documented", "Two structures enter the gallbladder and the lower third is separated from the liver bed; simulated CVS tag recorded."),
    event("lc-door-5", 2050000, 2051000, "door", "Door · entry", "Violet cap entered while wound open."),
    event("lc-hypo", 2040000, 2220000, "physio", "Transient hypotension", "MAP fell below 65 after insufflation; anaesthesia called it and pressure recovered after adjustment."),
    event("lc-swap-2", 2310000, 2311000, "swap", "Sterile position swap", "Amber and violet caps exchanged assistant-side positions while wound open."),
    event("lc-door-6", 2480000, 2481000, "door", "Door · exit", "Violet cap exited while wound open."),
    event("lc-close", 3600000, 4020000, "phase", "Closure", "Counts were correct; ports were closed and the wound-open interval ended."),
  ],
  clips: [
    clip("lc-traffic", "Room traffic while wound open", 1080000, 2520000, "roof", "Six door openings, seven unique people observed, and two sterile-field position swaps in the simulated room track."),
    clip("lc-cvs-clip", "Structures and critical view of safety", 1980000, 2040000, "lap", "Cystic duct, cystic artery, CBD boundary, Calot’s triangle and simulated CVS tag on one case clock."),
    clip("lc-hypo-clip", "Transient MAP below 65", 2040000, 2220000, "physio", "Anaesthesia calls a short hypotensive dip; pressure recovers after adjustment."),
    clip("lc-timeout-clip", "Timeout complete", 300000, 360000, "scribe", "S1 and S2 confirm timeout completion in the Even Scribe transcript."),
  ],
  timeline: [
    sentence("lc-t1", 300000, 360000, "Timeout completed before incision; identity, procedure, antibiotics, imaging and equipment were confirmed."),
    sentence("lc-t2", 1080000, 2520000, "During the wound-open interval, six door openings, seven unique people and two sterile-field position swaps were counted."),
    sentence("lc-t3", 1200000, 2040000, "Simulated overlays identified the cystic duct, cystic artery, CBD boundary and Calot’s triangle; a simulated critical-view-of-safety tag was recorded."),
    sentence("lc-t4", 2040000, 2220000, "A short MAP dip below 65 was called by anaesthesia and resolved after adjustment."),
    sentence("lc-t5", 3600000, 4020000, "Counts were correct and port closure was uneventful."),
  ],
  watchlist: [
    watch("lc-w-traffic", 1, "SSI traffic review", "Wound open: 6 door openings · 7 unique people · 2 sterile-field position swaps. Counts only; no infection-risk estimate.", "lc-traffic"),
    watch("lc-w-cvs", 2, "Critical view of safety", "Simulated structure/CVS tags recorded before division. Review the cited lap span.", "lc-cvs-clip"),
    watch("lc-w-bp", 3, "Transient hypotension", "MAP below 65 briefly after insufflation; recovered after anaesthetic adjustment.", "lc-hypo-clip"),
    watch("lc-w-postop", 4, "Routine PACU observations", "Observe pain, nausea, wounds and routine post-anaesthetic recovery.", "lc-close"),
  ],
  handoff: {
    summary: "Simulated laparoscopic cholecystectomy. EBL 25 mL. No drain. Countable room traffic and CVS spans are retained for review.",
    actions: ["Routine post-anaesthetic observations", "Review the cited CVS span if operative detail is needed", "Traffic item reports counts only; it does not estimate infection risk"],
  },
  transcript: [
    utterance("lctx1", 310000, "S1", "Patient and laparoscopic cholecystectomy confirmed."),
    utterance("lctx2", 335000, "S2", "Cefazolin is in. Imaging and equipment confirmed."),
    utterance("lctx3", 1210000, "S1", "Cystic duct is coming into view."),
    utterance("lctx4", 1390000, "S2", "Cystic artery behind it. Common duct remains inferior."),
    utterance("lctx5", 1870000, "S1", "Two structures into the gallbladder, lower third off the plate."),
    utterance("lctx6", 1900000, "S2", "Agreed. Critical view obtained."),
    utterance("lctx7", 2050000, "S2", "MAP is sixty-two after insufflation."),
    utterance("lctx8", 2070000, "S1", "Acknowledged. Holding traction."),
    utterance("lctx9", 2190000, "S2", "MAP recovered to seventy-one."),
    utterance("lctx10", 3650000, "S1", "Counts correct. Closing ports."),
  ],
  devices: [{ t_rel_ms: 2050000, device: "Mindray", event: "MAP below 65" }, { t_rel_ms: 2190000, device: "Mindray", event: "MAP recovered" }],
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
  family: "The gallbladder was removed using keyhole surgery. The operation was completed and the recovery team received the routine postoperative plan. A short drop in blood pressure resolved after an anaesthetic adjustment.",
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
