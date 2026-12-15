// The words of the anaesthesia record. Copied from the OT3 log vocabulary (~/ot3-intraop/vocabulary.json, version 1) and extended with the group `event`.
// Nothing here is read from the OT3 service: this module is the copy the repo owns.

import type { InterventionGroup } from "@/lib/handover/interventions";

export const VOCAB_VERSION = 1;

/** The groups an entry of the record may have. `blood_product` of the log is `blood` in the Handover (the group name the page already reads). */
export const ENTRY_GROUPS: InterventionGroup[] = ["technique", "airway", "drug", "fluid", "blood", "loss", "position", "line", "surgical", "note", "event"];

export const ENTRIES: Record<InterventionGroup, string[]> = {
  technique: ["general", "spinal", "epidural", "regional_block", "sedation", "combined"],
  airway: ["mask_ventilation", "lma_in", "lma_out", "intubation", "extubation", "manual_ventilation", "recruitment", "spontaneous_breathing", "oxygen_by_mask"],
  drug: ["induction_agent", "opioid", "relaxant", "reversal", "vasopressor", "anticholinergic", "antihypertensive", "local_anaesthetic", "antiemetic", "antibiotic", "other"],
  fluid: ["crystalloid", "colloid"],
  blood: ["red_cells", "plasma", "platelets"],
  loss: ["estimated_blood_loss", "urine_output"],
  position: ["supine", "lithotomy", "lateral", "prone", "head_up", "head_down", "sitting"],
  line: ["new_iv", "arterial_line_in", "central_line_in", "flush_or_sample", "transducer_zero", "cuff_moved"],
  surgical: ["incision", "insufflation_on", "insufflation_off", "tourniquet_up", "tourniquet_down", "cement", "clamp_on", "clamp_off", "closure_start"],
  note: ["note"],
  event: ["induction", "anaesthesia_start", "anaesthesia_end", "surgery_start", "surgery_end", "problem"],
};

export const DRUG_UNITS = ["mg", "mcg", "ml", "units", "mcg_kg_min", "mcg_kg_h", "mg_h", "ml_h"] as const;
export const UNIT_LABEL: Record<string, string> = { mcg_kg_min: "mcg/kg/min", mcg_kg_h: "mcg/kg/h", mg_h: "mg/h", ml_h: "mL/h", ml: "mL" };
export const unitLabel = (unit: string) => UNIT_LABEL[unit] ?? unit;

/** Drug names of the vocabulary by class (`presets`). */
export const DRUG_PRESETS: Record<string, string[]> = {
  induction_agent: ["propofol", "ketamine", "etomidate", "thiopentone"],
  opioid: ["fentanyl", "morphine", "tramadol"],
  relaxant: ["atracurium", "vecuronium", "rocuronium", "succinylcholine"],
  reversal: ["neostigmine", "sugammadex"],
  vasopressor: ["phenylephrine", "ephedrine", "mephentermine", "noradrenaline"],
  anticholinergic: ["atropine", "glycopyrrolate"],
  antihypertensive: ["labetalol", "esmolol", "nitroglycerin", "hydralazine"],
  local_anaesthetic: ["bupivacaine_heavy", "bupivacaine", "lignocaine", "ropivacaine"],
  antiemetic: ["ondansetron", "dexamethasone"],
  antibiotic: ["cefazolin", "ceftriaxone", "cefuroxime"],
  other: ["tranexamic_acid", "hydrocortisone", "calcium_gluconate"],
};

export const FLUID_PRESETS: Record<string, string[]> = { crystalloid: ["ringer_lactate", "normal_saline", "plasmalyte", "dns"], colloid: ["gelatin", "starch", "albumin"] };

/** Quick fluid chips of the vocabulary (`quick`). */
export const FLUID_QUICK = [
  { name: "ringer_lactate", entry: "crystalloid", volume_ml: 500, status: "completed" as const },
  { name: "normal_saline", entry: "crystalloid", volume_ml: 500, status: "completed" as const },
  { name: "ringer_lactate", entry: "crystalloid", volume_ml: 500, status: "started" as const },
];

export const OFFSETS_MIN = [0, 2, 5, 10];

/** Words of a name of the vocabulary: "ringer_lactate" is "ringer lactate". */
export const nameWords = (name: string) => name.replace(/_/g, " ");
/** A name of a drug as the page prints it: words with a capital ("Propofol"). */
export const nameCap = (name: string) => { const text = nameWords(name); return text.charAt(0).toUpperCase() + text.slice(1); };

/** The rates offered when an infusion is started, by drug name. */
export const INFUSION_RATES: Record<string, number[]> = { dexmedetomidine: [0.2, 0.4, 0.5, 0.7] };

/** The class of a drug name of the vocabulary, else "other". */
export function drugClass(name: string): string {
  const key = name.trim().toLowerCase().replace(/\s+/g, "_");
  for (const [entry, names] of Object.entries(DRUG_PRESETS)) if (names.includes(key)) return entry;
  return KNOWN_CLASS[key] ?? "other";
}
/** Drugs of the paper study that the log vocabulary has no class for. */
const KNOWN_CLASS: Record<string, string> = { midazolam: "other", paracetamol: "other", dexmedetomidine: "other" };

export const POSITIONS = ENTRIES.position;
export const PROBLEMS = ["hypotension treated", "desaturation", "bronchospasm", "laryngospasm", "arrhythmia", "difficult airway", "high spinal", "suspected anaphylaxis", "other"];
/** "More": the surgical and line entries other than the buttons of the row. */
export const MORE_SURGICAL = ["insufflation_on", "insufflation_off", "cement", "clamp_on", "clamp_off", "closure_start"];
export const MORE_LINES = ["new_iv", "arterial_line_in", "central_line_in", "flush_or_sample", "transducer_zero", "cuff_moved"];

// ---- the drug tray ----------------------------------------------------------------------------------------------------

export type TrayItem = { name: string; dose: number; unit: string; entry?: string; infusion?: boolean; /** A second drug given with the first (neostigmine with glycopyrrolate). */ also?: { name: string; dose: number; unit: string; entry?: string } };

/** A stored tray as the page may read it: only drugs with a name, a dose and a unit; a broken `also` is dropped. A damaged file can never stop the page. */
const isDrug = (item: unknown): item is { name: string; dose: number; unit: string } => Boolean(item) && typeof item === "object" && typeof (item as TrayItem).name === "string" && typeof (item as TrayItem).dose === "number" && typeof (item as TrayItem).unit === "string";
export function saneTray(items: unknown): TrayItem[] {
  if (!Array.isArray(items)) return [];
  return items.filter(isDrug).map((item) => {
    const also = (item as TrayItem).also;
    if (also === undefined) return item as TrayItem;
    if (isDrug(also)) return item as TrayItem;
    const rest = { ...(item as TrayItem) };
    delete rest.also;
    return rest;
  });
}

const T = (name: string, dose: number, unit: string, extra: Partial<TrayItem> = {}): TrayItem => ({ name, dose, unit, entry: drugClass(name), ...extra });

/** Presets by technique, from the OT3 log vocabulary and the ten paper records. The anaesthetists will correct them. */
export const TRAY_PRESETS: Record<"general" | "regional", TrayItem[]> = {
  general: [
    T("glycopyrrolate", 0.2, "mg"), T("midazolam", 1, "mg"), T("fentanyl", 100, "mcg"), T("propofol", 100, "mg"), T("atracurium", 25, "mg"), T("rocuronium", 50, "mg"),
    T("paracetamol", 1, "g"), T("ondansetron", 4, "mg"), T("neostigmine", 2.5, "mg", { also: { name: "glycopyrrolate", dose: 0.5, unit: "mg", entry: "anticholinergic" } }), T("ephedrine", 6, "mg"), T("phenylephrine", 100, "mcg"),
  ],
  regional: [
    T("midazolam", 1, "mg"), T("fentanyl", 50, "mcg"), T("ephedrine", 6, "mg"), T("phenylephrine", 100, "mcg"), T("atropine", 0.6, "mg"), T("ondansetron", 4, "mg"), T("paracetamol", 1, "g"),
    T("dexmedetomidine", 0.5, "mcg_kg_h", { infusion: true }),
  ],
};
export const trayLine = (item: TrayItem) => `${nameCap(item.name)} ${item.dose} ${unitLabel(item.unit)}`;

// ---- the set-up options ----------------------------------------------------------------------------------------------

export const TECHNIQUES = ["general", "spinal", "epidural", "nerve block", "sedation", "local infiltration"] as const;
export type Technique = (typeof TECHNIQUES)[number];
export const AIRWAY_TYPES = ["none", "face mask", "nasal cannula", "simple oxygen mask", "non-rebreather mask", "laryngeal mask", "tracheal tube"] as const;
