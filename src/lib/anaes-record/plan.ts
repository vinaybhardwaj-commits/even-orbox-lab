// What the case pack already holds for the set-up cards: the plan, the pre-anaesthesia facts, the monitors the capture holds. Read only.

import type { CasePack } from "@/lib/case-types";
import { recordV2 } from "@/lib/record-v2";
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
  const pac = recordV2(pack).pac;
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

/** The facts of the pre-anaesthesia record for card 1, as strings; a missing one is left out. */
export function beforeOf(pack: CasePack): Record<string, string> {
  const pac = recordV2(pack).pac;
  const out: Record<string, string> = {};
  if (!pac) return out;
  if (pac.asa != null) out.asa = String(pac.asa);
  const base = pac.baseline;
  if (base?.weight_kg != null) out.weight = String(base.weight_kg);
  if (base?.sbp != null) out.sbp = String(base.sbp);
  if (base?.dbp != null) out.dbp = String(base.dbp);
  if (base?.hr != null) out.pulse = String(base.hr);
  if (base?.spo2 != null) out.spo2 = String(base.spo2);
  if (pac.fasting) out.npo = pac.fasting;
  if (pac.allergies?.length) out.allergy = pac.allergies.join(", ");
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
