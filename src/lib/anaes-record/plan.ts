// What the case pack already holds for the set-up cards: the plan, the pre-anaesthesia facts, the monitors the capture holds. Read only.

import type { CasePack } from "@/lib/case-types";
import { pacOf, type PacFill } from "@/lib/pac";
import { cleanRows } from "@/lib/vitals";
import { entryKey } from "@/lib/handover/interventions";
import { isLogged } from "./model";

export type Planned = { techniques: string[]; airway: string | null };

const BY_ENTRY: Record<string, string[]> = { general: ["general"], spinal: ["spinal"], epidural: ["epidural"], "regional block": ["nerve block"], sedation: ["sedation"], combined: ["spinal", "epidural"] };

/** The technique and airway the pack holds: its technique and airway items (not the record's own), else the words of the pre-anaesthesia plan and airway. Null when it holds none. */
export function plannedOf(pack: CasePack): Planned | null {
  const techniques: string[] = [];
  const add = (...names: string[]) => { for (const name of names) if (!techniques.includes(name)) techniques.push(name); };
  const items = (pack.interventions ?? []).filter((item) => !isLogged(item));
  for (const item of items) if (item.group === "technique") add(...(BY_ENTRY[entryKey(item.entry)] ?? []));
  const pac = pacOf(pack)?.facts ?? null;
  const plan = [pac?.anaesthesia_plan, pac?.plan].filter(Boolean).join(" ");
  if (!techniques.length && plan) {
    if (/\b(?:general|\bGA\b|ETT|intubat)/i.test(plan)) add("general");
    if (/\bspinal|subarachnoid\b/i.test(plan)) add("spinal");
    if (/\bepidural\b/i.test(plan)) add("epidural");
    if (/\bblock\b/i.test(plan)) add("nerve block");
    if (/\bsedation|MAC\b/i.test(plan)) add("sedation");
    if (/\blocal (?:anaesthe|infiltrat)/i.test(plan)) add("local infiltration");
  }
  let airway: string | null = null;
  const said = [pac?.airway, plan].filter(Boolean).join(" ");
  if (items.some((item) => item.group === "airway" && entryKey(item.entry) === "intubation") || /\b(?:intubat|ETT|endotracheal|tracheal tube|nasal tube|oral tube)/i.test(said)) airway = "tracheal tube";
  else if (items.some((item) => item.group === "airway" && entryKey(item.entry) === "lma in") || /\b(?:LMA|laryngeal mask)\b/i.test(said)) airway = "laryngeal mask";
  else if (/\bnasal (?:cannula|prong)/i.test(said)) airway = "nasal cannula";
  else if (/\bface ?mask|mask ventilation\b/i.test(said)) airway = "face mask";
  return techniques.length || airway ? { techniques, airway } : null;
}

/**
 * What card 1 ("Before anaesthesia") opens with. ASA, Mallampati, weight, fasting, allergy and premedication come from the PAC (mark "PAC");
 * the same-day pressure, pulse and SpO₂ come from the first monitor values of the case (mark "Monitor"). A field the pack lacks is left out.
 */
export function beforeOf(pack: CasePack): Record<string, PacFill> {
  const out: Record<string, PacFill> = {};
  const pac = pacOf(pack);
  if (pac) {
    const put = (key: string, value: string | null | undefined) => { if (value) out[key] = { value, mark: "PAC" }; };
    put("asa", pac.asa !== null ? String(pac.asa) : null);
    put("mallampati", pac.mallampati);
    put("weight", pac.weightKg !== null ? String(pac.weightKg) : null);
    put("npo", pac.facts.fasting);
    put("allergy", pac.facts.allergies.length ? pac.facts.allergies.join(", ") : null);
    put("premed", pac.facts.premedication);
  }
  const rows = cleanRows(pack.physio);
  const pressure = rows.find((row) => row.art || row.cuff);
  const reading = pressure?.art ?? pressure?.cuff ?? null;
  if (reading) { out.sbp = { value: String(Math.round(reading.sys)), mark: "Monitor" }; out.dbp = { value: String(Math.round(reading.dia)), mark: "Monitor" }; }
  const rate = rows.find((row) => (row.hr ?? row.pulse) != null);
  if (rate) out.pulse = { value: String(Math.round((rate.hr ?? rate.pulse) as number)), mark: "Monitor" };
  const spo2 = rows.find((row) => row.spo2 != null);
  if (spo2) out.spo2 = { value: String(Math.round(spo2.spo2 as number)), mark: "Monitor" };
  return out;
}

/** The monitors the capture holds, in words ("ECG", "SpO₂", "Cuff pressure", "EtCO₂", "Temperature"). */
export function detectedMonitors(pack: Pick<CasePack, "physio">): { names: string[]; etco2: boolean } {
  const has = (key: "hr" | "pulse" | "spo2" | "etco2" | "temp" | "nibp_sys" | "sys") => pack.physio.some((row) => row[key] !== null && row[key] !== undefined);
  const names = [
    has("hr") ? "ECG" : "", has("spo2") ? "SpO₂" : "", has("nibp_sys") ? "Cuff pressure" : "", has("sys") ? "Arterial pressure" : "", has("etco2") ? "EtCO₂" : "", has("temp") ? "Temperature" : "",
  ].filter(Boolean);
  return { names, etco2: has("etco2") };
}
