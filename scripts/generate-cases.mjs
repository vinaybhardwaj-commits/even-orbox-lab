import { mkdirSync, writeFileSync, createWriteStream } from "node:fs";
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
const utterance = (id, t_rel_ms, role, text) => ({ id, t_rel_ms, role, text });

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

const primaryEvents = [
  event("evt-timeout-open", 780000, 840000, "process", "Timeout paused: laterality not verbalised", "Scrub nurse stopped progression until left-sided site and imaging were confirmed."),
  event("evt-timeout-done", 900000, 960000, "process", "Timeout completed", "Team verbally confirmed patient, left side, procedure, imaging, antibiotics and equipment."),
  event("evt-hypotension", 8040000, 8400000, "physio", "MAP 58 during critical cranial step", "Anaesthesia called MAP 58; surgery acknowledged and paused. Phenylephrine given; pressure recovered over about six minutes."),
  event("evt-bleed", 9060000, 9300000, "field", "Brief bleeding with loss of view", "Venous bleeding obscured the field briefly. Suction and haemostasis restored the view."),
  event("evt-door", 9840000, 9900000, "environment", "Door open and alarm during microscope work", "Door opened for an equipment query; anaesthesia alarm was audible. Team requested quiet and door closure."),
  event("evt-count", 12120000, 12300000, "process", "Count discrepancy caught before closure", "Scrub nurse identified one missing patty before closure; it was located and the count reconciled."),
  event("evt-close", 12600000, 13200000, "phase", "Closure", "Dura and wound closure followed reconciled count."),
  event("evt-weakness", 13860000, 14040000, "neuro", "New right-hand weakness at emergence", "Right grip was 4/5 compared with left 5/5. Surgeon requested focused PACU neurological observations."),
];
const primaryClips = [
  clip("clip-weakness", "Emergence: right grip 4/5", 13860000, 14040000, "room", "New right-hand weakness identified during emergence."),
  clip("clip-hypotension", "MAP 58 · call and response", 8040000, 8400000, "physio", "Anaesthesia calls hypotension; surgery acknowledges; phenylephrine and recovery."),
  clip("clip-bleed", "Brief bleed · view restored", 9060000, 9300000, "field", "Brief loss of view during venous bleeding."),
  clip("clip-count", "Count discrepancy resolved", 12120000, 12300000, "transcript", "Scrub nurse stops closure until missing patty is found."),
];
const primaryTimeline = [
  sentence("tl-1", 780000, 960000, "Timeout paused for incomplete laterality confirmation, then completed before incision."),
  sentence("tl-2", 8040000, 8400000, "MAP fell to 58 during a critical cranial step; anaesthesia called it, surgery acknowledged, phenylephrine was given, and pressure recovered over about six minutes."),
  sentence("tl-3", 9060000, 9300000, "Brief venous bleeding caused loss of view; suction and haemostasis restored the field."),
  sentence("tl-4", 12120000, 12300000, "A count discrepancy was identified by the scrub nurse and resolved before closure."),
  sentence("tl-5", 13860000, 14040000, "At emergence, right grip was 4/5; focused neurological observation was requested for PACU."),
];
const primaryWatch = [
  watch("w-neuro", 1, "Right-hand weakness", "Right grip 4/5 at emergence. Compare sides hourly; escalate any deterioration.", "evt-weakness"),
  watch("w-bp", 2, "Hypotension history", "MAP 58 intraoperatively, responsive to phenylephrine. Maintain ordered blood-pressure range.", "evt-hypotension"),
  watch("w-bleed", 3, "Bleeding / drain", "EBL 350 mL; brief controlled venous bleed. Drain remains in situ.", "evt-bleed"),
  watch("w-seizure", 4, "Seizure precaution", "Levetiracetam given; continue prescribed dosing and seizure observations.", "evt-close"),
];
const transcript = [
  utterance("tx1", 790000, "Scrub", "Stop. We have not verbalised the side."),
  utterance("tx2", 910000, "Surgeon", "Left supratentorial craniotomy confirmed against imaging."),
  utterance("tx3", 930000, "Anaesthesia", "Antibiotic is in. Patient and procedure confirmed."),
  utterance("tx4", 8040000, "Anaesthesia", "MAP is fifty-eight and falling."),
  utterance("tx5", 8055000, "Surgeon", "Acknowledged. Holding here."),
  utterance("tx6", 8080000, "Anaesthesia", "Phenylephrine given."),
  utterance("tx7", 8380000, "Anaesthesia", "MAP back to seventy-three and stable."),
  utterance("tx8", 9060000, "Surgeon", "I have lost the view. Suction please."),
  utterance("tx9", 9180000, "Surgeon", "Bleeding controlled. View is back."),
  utterance("tx10", 9840000, "Circulator", "Door opening for an equipment question."),
  utterance("tx11", 9860000, "Surgeon", "Microscope work. Please close the door and quiet the alarm."),
  utterance("tx12", 12120000, "Scrub", "Count is short one patty. We are not closing."),
  utterance("tx13", 12270000, "Scrub", "Found and reconciled. Count correct."),
  utterance("tx14", 13860000, "Anaesthesia", "Awake enough for hand squeeze."),
  utterance("tx15", 13920000, "Surgeon", "Right grip four of five, left five of five. PACU needs focused neuro observations."),
];

makePack("sim-craniotomy", {
  duration: 14520,
  dips: [[8220, 180, 31]],
  manifest: { case_id: "sim-craniotomy", clock: { t0: "2026-08-30T09:04:00+01:00", duration_ms: 14520000 }, flag: "simulated", procedure: "Elective left supratentorial craniotomy", sources: ["physio", "transcript", "devices", "environment", "schematic-room", "schematic-field"], offsets: { physio: 0, transcript: 0 } },
  meta: { case_label: "SIM craniotomy", banner: "SIMULATED", procedure: "Elective supratentorial craniotomy, left", date: "30 Aug 2026", start: "09:04", end: "13:06", patient: "SIM-2041", asa: "ASA 2", team: [{ role: "Surgeon", name: "Simulation faculty" }, { role: "Anaesthesia", name: "Simulation faculty" }], ebl: "350 mL", neuro: "Right grip 4/5", drain: "In situ", medications: ["Levetiracetam"] },
  phases: [phase("p1", "Set-up & timeout", 0, 1200000), phase("p2", "Approach", 1200000, 6600000), phase("p3", "Critical cranial step", 6600000, 10800000), phase("p4", "Closure", 10800000, 13200000), phase("p5", "Emergence & handover", 13200000, 14520000)],
  events: primaryEvents, clips: primaryClips, timeline: primaryTimeline, watchlist: primaryWatch,
  handoff: { summary: "Left supratentorial craniotomy. EBL 350 mL. Drain in situ. New right grip 4/5 at emergence.", actions: ["Hourly bilateral grip and limb assessment", "Maintain prescribed blood-pressure range", "Observe drain output and seizure activity", "Continue levetiracetam as prescribed"] },
  transcript,
  devices: [{ t_rel_ms: 8080000, device: "infusion", event: "phenylephrine bolus documented" }, { t_rel_ms: 14000000, device: "drain", event: "drain connected" }],
  environment: [{ t_rel_ms: 9840000, event: "door_open" }, { t_rel_ms: 9860000, event: "alarm_audible" }, { t_rel_ms: 9900000, event: "door_closed" }],
  family: "The operation to remove the left-sided brain lesion was completed. A short period of low blood pressure and a brief episode of bleeding were treated during the operation. At waking, the right hand was slightly weaker than the left, so the recovery team was asked to monitor strength closely.",
});

makePack("track-a", {
  duration: 5400, dips: [[2580, 150, 27]], tempStart: 36.5, tempEnd: 35.8,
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

makePack("sim-lap-chole", {
  duration: 3600, dips: [[1590, 100, 25]],
  manifest: { case_id: "sim-lap-chole", clock: { t0: "2026-08-30T14:10:00+01:00", duration_ms: 3600000 }, flag: "simulated", procedure: "Laparoscopic cholecystectomy", sources: ["physio", "transcript", "schematic-room", "schematic-field"], offsets: { physio: 0, transcript: 0 } },
  meta: { case_label: "SIM lap chole", banner: "SIMULATED", procedure: "Laparoscopic cholecystectomy", date: "30 Aug 2026", start: "14:10", end: "15:10", patient: "SIM-2088", asa: "ASA 2", team: [], ebl: "20 mL", neuro: "No new finding documented", drain: "None", medications: [] },
  phases: [phase("lc-p1", "Procedure", 0, 3180000), phase("lc-p2", "Closure", 3180000, 3600000)],
  events: [event("lc-timeout", 300000, 360000, "process", "Timeout completed", "Patient, procedure, antibiotics and imaging confirmed."), event("lc-hypo", 1500000, 1680000, "physio", "Transient hypotension", "Short dip after insufflation; recovered with anaesthetic adjustment."), event("lc-view", 2220000, 2340000, "field", "Scope view briefly lost", "Lens cleared and view restored."), event("lc-close", 3180000, 3420000, "phase", "Uneventful close", "Counts correct and ports closed.")],
  clips: [clip("lc-clip", "Transient hypotension", 1500000, 1680000, "physio", "Short dip after insufflation.")],
  timeline: [sentence("lc-t1", 300000, 360000, "Timeout completed before incision."), sentence("lc-t2", 1500000, 1680000, "A short hypotensive dip followed insufflation and resolved."), sentence("lc-t3", 3180000, 3420000, "Counts were correct and closure was uneventful.")],
  watchlist: [watch("lc-w1", 1, "Routine post-anaesthetic observations", "No unresolved intraoperative issue identified.", "lc-close")],
  handoff: { summary: "Uncomplicated simulated laparoscopic cholecystectomy.", actions: ["Routine post-anaesthetic observations"] },
  transcript: [utterance("lctx1", 320000, "Surgeon", "Timeout complete."), utterance("lctx2", 1510000, "Anaesthesia", "Pressure dipped after insufflation; adjusting now."), utterance("lctx3", 1650000, "Anaesthesia", "Pressure recovered."), utterance("lctx4", 2250000, "Surgeon", "Scope view lost; clear the lens."), utterance("lctx5", 2320000, "Surgeon", "View restored.")],
  family: "The gallbladder was removed using keyhole surgery. A short drop in blood pressure resolved during the operation, and the operation closed without further concern.",
});

save(join(root, "index.json"), { cases: ["sim-craniotomy", "sim-lap-chole", "track-a"] });
