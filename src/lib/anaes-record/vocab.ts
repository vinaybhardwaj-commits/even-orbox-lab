// The words of the anaesthesia record. Copied from the OT3 log vocabulary (~/ot3-intraop/vocabulary.json, version 1) and extended with the group `event`.
// Nothing here is read from the OT3 service: this module is the copy the repo owns.

import type { InterventionGroup } from "@/lib/handover/interventions";

export const VOCAB_VERSION = 1;

/** The groups an entry of the record may have. `blood_product` of the log is `blood` in the Handover (the group name the page already reads). */
export const ENTRY_GROUPS: InterventionGroup[] = ["technique", "airway", "drug", "fluid", "blood", "loss", "position", "line", "surgical", "note", "event"];

export const ENTRIES: Record<InterventionGroup, string[]> = {
  technique: ["general", "spinal", "epidural", "regional_block", "sedation", "combined"],
  airway: ["mask_ventilation", "lma_in", "lma_out", "intubation", "extubation", "manual_ventilation", "recruitment", "spontaneous_breathing", "oxygen_by_mask"],
  drug: ["induction_agent", "opioid", "relaxant", "reversal", "vasopressor", "anticholinergic", "antihypertensive", "local_anaesthetic", "antiemetic", "antibiotic", "other", "analgesic", "steroid", "anticonvulsant", "diuretic", "anticoagulant", "uterotonic", "sclerosant", "electrolyte", "antacid", "bronchodilator", "topical", "volatile"],
  fluid: ["crystalloid", "colloid", "irrigation"],
  blood: ["red_cells", "plasma", "platelets"],
  loss: ["estimated_blood_loss", "urine_output"],
  position: ["supine", "lithotomy", "lateral", "prone", "head_up", "head_down", "sitting"],
  line: ["new_iv", "arterial_line_in", "central_line_in", "flush_or_sample", "transducer_zero", "cuff_moved"],
  surgical: ["incision", "insufflation_on", "insufflation_off", "tourniquet_up", "tourniquet_down", "cement", "clamp_on", "clamp_off", "closure_start"],
  note: ["note"],
  event: ["induction", "anaesthesia_start", "anaesthesia_end", "surgery_start", "surgery_end", "problem", "block_height", "bromage", "block_check", "sedation_score"],
};

export const DRUG_UNITS = ["mg", "mcg", "ml", "units", "mcg_kg_min", "mcg_kg_h", "mg_h", "ml_h", "mcg_min", "percent", "meq"] as const;
export const UNIT_LABEL: Record<string, string> = { mcg_kg_min: "mcg/kg/min", mcg_kg_h: "mcg/kg/h", mg_h: "mg/h", ml_h: "mL/h", ml: "mL", mcg_min: "mcg/min", percent: "%", meq: "mEq" };
export const unitLabel = (unit: string) => UNIT_LABEL[unit] ?? unit;

// ---- the drugs ------------------------------------------------------------------------------------------------------------

export const ROUTES = ["iv", "im", "intrathecal", "epidural", "perineural", "infiltration", "topical", "inhaled", "irrigation"] as const;
export type Route = (typeof ROUTES)[number];

/**
 * One generic drug. `dose` and `unit` are the usual adult dose (the anaesthetist checks it); `uses` is the number of cases of the last 180 days that billed it from the OT stores of EHRC
 * (0: not billed from the OT store, written on the paper records); `aliases` are brand names in lower case, so a typed brand finds the generic.
 */
export type Drug = { name: string; cls: string; dose: number; unit: string; route: Route; uses: number; aliases: string[] };
const D = (name: string, cls: string, dose: number, unit: string, route: Route, uses: number, aliases: string[] = []): Drug => ({ name, cls, dose, unit, route, uses, aliases });

/** The classes a drug entry may have. The first eleven are the log's own; the rest came with the theatre billing of November 2026. */
export const DRUG_CLASSES = ["induction_agent", "opioid", "relaxant", "reversal", "vasopressor", "anticholinergic", "antihypertensive", "local_anaesthetic", "antiemetic", "antibiotic", "other",
  "analgesic", "steroid", "anticonvulsant", "diuretic", "anticoagulant", "uterotonic", "sclerosant", "electrolyte", "antacid", "bronchodilator", "topical", "volatile"] as const;

/** Every drug given in EHRC's theatres. A name that was in the vocabulary before keeps its class, so an old record reads the same. */
export const DRUGS: Drug[] = [
  D("propofol", "induction_agent", 100, "mg", "iv", 147, ["neorof", "diprivan", "fresofol"]),
  D("ketamine", "induction_agent", 50, "mg", "iv", 8, ["ketmin", "aneket"]),
  D("etomidate", "induction_agent", 20, "mg", "iv", 4, ["troymidate"]),
  D("thiopentone", "induction_agent", 300, "mg", "iv", 0),
  D("fentanyl", "opioid", 100, "mcg", "iv", 0),
  D("morphine", "opioid", 3, "mg", "iv", 0),
  D("tramadol", "opioid", 50, "mg", "iv", 26, ["supridol"]),
  D("pentazocine", "opioid", 30, "mg", "im", 25, ["tazowin", "fortwin"]),
  D("buprenorphine", "opioid", 0.3, "mg", "iv", 9, ["tidigesic", "buprigesic"]),
  D("atracurium", "relaxant", 25, "mg", "iv", 15, ["tracrium", "atrabloc", "artacil"]),
  D("vecuronium", "relaxant", 4, "mg", "iv", 1, ["norcuron", "neovec"]),
  D("rocuronium", "relaxant", 50, "mg", "iv", 88, ["esmeron", "aesroc", "rocunium"]),
  D("succinylcholine", "relaxant", 100, "mg", "iv", 1, ["scoline", "sucol"]),
  D("neostigmine", "reversal", 2.5, "mg", "iv", 19, ["myo pyrolate"]),
  D("sugammadex", "reversal", 200, "mg", "iv", 90, ["sugarev", "reversee", "bridion"]),
  D("phenylephrine", "vasopressor", 100, "mcg", "iv", 0),
  D("ephedrine", "vasopressor", 6, "mg", "iv", 2, ["efipress"]),
  D("mephentermine", "vasopressor", 6, "mg", "iv", 17, ["termin", "mephentine"]),
  D("noradrenaline", "vasopressor", 8, "mcg", "iv", 8, ["levophed", "adrenor"]),
  D("adrenaline", "vasopressor", 10, "mcg", "iv", 35, ["vasocon"]),
  D("atropine", "anticholinergic", 0.6, "mg", "iv", 27, ["tropine"]),
  D("glycopyrrolate", "anticholinergic", 0.2, "mg", "iv", 120, ["pyrolate", "robinul"]),
  D("labetalol", "antihypertensive", 10, "mg", "iv", 1, ["lablol"]),
  D("esmolol", "antihypertensive", 30, "mg", "iv", 11, ["miniblock", "esocard"]),
  D("nitroglycerin", "antihypertensive", 50, "mcg", "iv", 4, ["nitroplus"]),
  D("hydralazine", "antihypertensive", 5, "mg", "iv", 0),
  D("diltiazem", "antihypertensive", 10, "mg", "iv", 6, ["dilzem"]),
  D("bupivacaine_heavy", "local_anaesthetic", 15, "mg", "intrathecal", 62, ["anawin heavy", "sensorcaine heavy", "marcaine heavy"]),
  D("bupivacaine", "local_anaesthetic", 50, "mg", "infiltration", 46, ["anawin", "bipivac", "sensorcaine", "marcaine"]),
  D("lignocaine", "local_anaesthetic", 100, "mg", "infiltration", 70, ["lox", "loxicard", "xylocaine"]),
  D("lignocaine_with_adrenaline", "local_anaesthetic", 100, "mg", "infiltration", 39, ["lox with adrenaline", "lignox", "lignospan", "xylocaine with adrenaline"]),
  D("ropivacaine", "local_anaesthetic", 150, "mg", "perineural", 52, ["ropin", "naropin"]),
  D("ropivacaine_heavy", "local_anaesthetic", 15, "mg", "intrathecal", 5, ["ropin heavy"]),
  D("ondansetron", "antiemetic", 4, "mg", "iv", 105, ["emeset", "ondem", "zofran"]),
  D("dexamethasone", "antiemetic", 8, "mg", "iv", 92, ["dexona", "decadron"]),
  D("metoclopramide", "antiemetic", 10, "mg", "iv", 2, ["perinorm"]),
  D("cefazolin", "antibiotic", 2, "g", "iv", 0),
  D("ceftriaxone", "antibiotic", 1, "g", "iv", 2, ["monocef", "xone"]),
  D("cefuroxime", "antibiotic", 1.5, "g", "iv", 8, ["zocef", "supacef"]),
  D("cefoperazone_sulbactam", "antibiotic", 1.5, "g", "iv", 5, ["magnex", "magnex forte", "cefosed s", "cefosed"]),
  D("gentamicin", "antibiotic", 80, "mg", "iv", 19, ["genticyn"]),
  D("amikacin", "antibiotic", 500, "mg", "iv", 9, ["mikastar"]),
  D("amoxicillin_clavulanate", "antibiotic", 1.2, "g", "iv", 13, ["augmentin", "advent", "clavam"]),
  D("vancomycin", "antibiotic", 1, "g", "iv", 3, ["vanking"]),
  D("meropenem", "antibiotic", 1, "g", "iv", 3, ["mero", "merrem"]),
  D("piperacillin_tazobactam", "antibiotic", 4.5, "g", "iv", 1, ["tazact"]),
  D("metronidazole", "antibiotic", 500, "mg", "iv", 1, ["metrogyl", "flagyl"]),
  D("tranexamic_acid", "other", 1, "g", "iv", 21, ["pause", "cyklokapron"]),
  D("hydrocortisone", "other", 100, "mg", "iv", 15, ["cort s", "efcorlin"]),
  D("calcium_gluconate", "other", 1, "g", "iv", 3, ["gluci"]),
  D("midazolam", "other", 1, "mg", "iv", 110, ["mezolam", "midof"]),
  D("dexmedetomidine", "other", 0.5, "mcg_kg_h", "iv", 30, ["dextomid", "precedex"]),
  D("clonidine", "other", 50, "mcg", "iv", 14, ["cloneon"]),
  D("methylene_blue", "other", 50, "mg", "iv", 2, ["bluevin"]),
  D("naloxone", "other", 0.1, "mg", "iv", 2, ["nex", "narcan"]),
  D("pheniramine", "other", 22.5, "mg", "iv", 2, ["avil"]),
  D("acetylcysteine", "other", 600, "mg", "iv", 2, ["mucomix"]),
  D("paracetamol", "other", 1, "g", "iv", 143, ["neomol"]),
  D("diclofenac", "analgesic", 75, "mg", "im", 43, ["dynapar", "jonac", "voveran"]),
  D("ketorolac", "analgesic", 30, "mg", "iv", 1, ["ketorol", "toradol"]),
  D("triamcinolone", "steroid", 40, "mg", "infiltration", 25, ["tricort", "kenacort"]),
  D("budesonide", "steroid", 200, "mcg", "inhaled", 1, ["budecort"]),
  D("levetiracetam", "anticonvulsant", 500, "mg", "iv", 5, ["levipil", "epicetam"]),
  D("phenytoin", "anticonvulsant", 1000, "mg", "iv", 2, ["epsolin", "eptoin"]),
  D("furosemide", "diuretic", 20, "mg", "iv", 9, ["lasix"]),
  D("mannitol", "diuretic", 25, "g", "iv", 2, ["ashtol"]),
  D("heparin", "anticoagulant", 5000, "units", "iv", 13, ["caprin", "celhep"]),
  D("oxytocin", "uterotonic", 5, "units", "iv", 3, ["evatocin", "syntocinon", "pitocin"]),
  D("carbetocin", "uterotonic", 100, "mcg", "iv", 1, ["caritec", "duratocin"]),
  D("sodium_tetradecyl_sulphate", "sclerosant", 2, "ml", "iv", 4, ["setrol", "fibrovein"]),
  D("polidocanol", "sclerosant", 2, "ml", "iv", 2, ["asklerol"]),
  D("magnesium_sulphate", "electrolyte", 1, "g", "iv", 36, ["magneon"]),
  D("sodium_bicarbonate", "electrolyte", 50, "ml", "iv", 10, ["sodac"]),
  D("potassium_chloride", "electrolyte", 20, "meq", "iv", 2, ["potcl"]),
  D("pantoprazole", "antacid", 40, "mg", "iv", 15, ["pandiff", "pantop"]),
  D("ranitidine", "antacid", 50, "mg", "iv", 1, ["ranitas", "zinetac"]),
  D("salbutamol", "bronchodilator", 200, "mcg", "inhaled", 1, ["asthalin", "ventolin"]),
  D("lignocaine_jelly", "topical", 10, "ml", "topical", 147, ["lox jelly", "xylocaine jelly"]),
  D("haemocoagulase", "topical", 1, "ml", "topical", 25, ["botroclot", "botropase", "reptilase"]),
  D("sevoflurane", "volatile", 2, "percent", "inhaled", 39, ["sevura", "sevorane"]),
  D("isoflurane", "volatile", 1.2, "percent", "inhaled", 20, ["sosrane", "forane"]),
];

/** Drug names of the vocabulary by class (`presets`), derived from DRUGS. */
export const DRUG_PRESETS: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {};
  for (const cls of DRUG_CLASSES) out[cls] = [];
  for (const drug of DRUGS) out[drug.cls].push(drug.name);
  return out;
})();

/** Words of a name of the vocabulary: "ringer_lactate" is "ringer lactate". */
export const nameWords = (name: string) => name.replace(/_/g, " ");
/** A name of a drug as the page prints it: words with a capital ("Propofol"). */
export const nameCap = (name: string) => { const text = nameWords(name); return text === "dns" ? "DNS" : text.charAt(0).toUpperCase() + text.slice(1); };
const keyOf = (text: string) => text.trim().toLowerCase().replace(/\s+/g, "_");

/** The class of a drug name of the vocabulary, else "other". */
export function drugClass(name: string): string {
  const key = keyOf(name);
  return DRUGS.find((drug) => drug.name === key)?.cls ?? "other";
}
export const drugOf = (name: string): Drug | undefined => DRUGS.find((drug) => drug.name === keyOf(name));

/** The generic a typed name stands for: a generic name or an exact brand name. Null for any other text. */
export function genericOf(text: string): Drug | null {
  const find = (words: string) => DRUGS.find((drug) => nameWords(drug.name) === words) ?? DRUGS.find((drug) => drug.aliases.includes(words)) ?? null;
  const words = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!words) return null;
  return find(words) ?? (bareName(words) ? find(bareName(words)) : null);
}

/** "+ Drug": the drugs whose generic name or brand name holds what was typed. Order: an exact generic or brand name, then a name that starts with it (or has a word that does), then a name that holds it; then the most used. */
/** A typed name without strength and pack words ("Lox 2%" is "lox", "Dynapar AQ" is "dynapar", "Pandiff IV 40mg" is "pandiff"). */
export const bareName = (text: string) => text.trim().toLowerCase().replace(/\b\d+(\.\d+)?\s*(%|mg|mcg|ml|g|iu|w\/v)?(?=\s|$)/g, " ").replace(/%/g, " ").replace(/\b(inj|injection|iv|im|aq|vial|amp|ampoule|bag|bottle|infusion|tab|syrup|1's)\b/g, " ").replace(/\s+/g, " ").trim();

export function drugSearch(text: string, limit = 8): { drug: Drug; via: string | null }[] {
  const raw = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!raw) return [];
  const exact = searchOnce(raw, limit);
  if (exact.length) return exact;
  const bare = bareName(raw);
  return bare && bare !== raw ? searchOnce(bare, limit) : [];
}

function searchOnce(q: string, limit: number): { drug: Drug; via: string | null }[] {
  const hits: { drug: Drug; via: string | null; rank: number }[] = [];
  for (const drug of DRUGS) {
    const generic = nameWords(drug.name);
    const found: [string | null, number][] = [];
    if (generic === q) found.push([null, 0]); else if (generic.startsWith(q) || generic.includes(` ${q}`)) found.push([null, 1]); else if (generic.includes(q)) found.push([null, 3]);
    for (const alias of drug.aliases) { if (alias === q) found.push([alias, 0]); else if (alias.startsWith(q) || alias.includes(` ${q}`)) found.push([alias, 2]); else if (alias.includes(q)) found.push([alias, 4]); }
    if (!found.length) continue;
    const [via, rank] = found.sort((a, b) => a[1] - b[1])[0];
    hits.push({ drug, via, rank });
  }
  return hits.sort((a, b) => a.rank - b.rank || b.drug.uses - a.drug.uses).slice(0, limit).map(({ drug, via }) => ({ drug, via }));
}

// ---- infusions and gases ----------------------------------------------------------------------------------------------

/** A drug given as a running rate: start, rate change and stop. `rates` are the rates offered; `start` is the one the form opens with. */
export type Infusion = { name: string; entry: string; unit: string; rates: number[]; start: number };

export const INFUSIONS: Infusion[] = [
  { name: "dexmedetomidine", entry: "other", unit: "mcg_kg_h", rates: [0.2, 0.4, 0.5, 0.7], start: 0.5 },
  { name: "propofol", entry: "induction_agent", unit: "mcg_kg_min", rates: [50, 75, 100, 150], start: 100 },
  { name: "noradrenaline", entry: "vasopressor", unit: "mcg_kg_min", rates: [0.05, 0.1, 0.2], start: 0.05 },
  { name: "adrenaline", entry: "vasopressor", unit: "mcg_kg_min", rates: [0.02, 0.05, 0.1], start: 0.02 },
  { name: "nitroglycerin", entry: "antihypertensive", unit: "mcg_min", rates: [5, 10, 20, 50], start: 5 },
  { name: "esmolol", entry: "antihypertensive", unit: "mcg_kg_min", rates: [50, 100, 200], start: 50 },
];

/** The running drugs and gases by name: a hit of "+ Drug" on one of them opens the start form, never a bolus. */
export const runningOf = (name: string): { item: Infusion; gas: boolean } | undefined => { const key = keyOf(name); const gas = GASES.find((item) => item.name === key); const inf = INFUSIONS.find((item) => item.name === key); return gas ? { item: gas, gas: true } : inf ? { item: inf, gas: false } : undefined; };

/** The volatile agents: on, concentration change, off. The oxygen, air and nitrous oxide fraction is read from the ventilator and is not entered here. */
export const GASES: Infusion[] = [
  { name: "sevoflurane", entry: "volatile", unit: "percent", rates: [0.5, 1, 1.5, 2, 2.5, 3], start: 2 },
  { name: "isoflurane", entry: "volatile", unit: "percent", rates: [0.5, 1, 1.2, 1.5, 2, 2.5, 3], start: 1.2 },
];

/** The rates offered when an infusion or a gas is started, by drug name. */
export const INFUSION_RATES: Record<string, number[]> = Object.fromEntries([...INFUSIONS, ...GASES].map((item) => [item.name, item.rates]));

// ---- fluids ----------------------------------------------------------------------------------------------------------------

/** `irrigation` is a fluid that goes into the patient's cavity, not the vein: its volume is never added to the crystalloid total. */
export const FLUID_PRESETS: Record<string, string[]> = { crystalloid: ["ringer_lactate", "normal_saline", "plasmalyte", "dns"], colloid: ["gelatin", "starch", "albumin"], irrigation: ["glycine_1.5_%_irrigation"] };

/** Quick fluid chips of the vocabulary (`quick`). */
export const FLUID_QUICK = [
  { name: "ringer_lactate", entry: "crystalloid", volume_ml: 500, status: "completed" as const },
  { name: "normal_saline", entry: "crystalloid", volume_ml: 500, status: "completed" as const },
  { name: "ringer_lactate", entry: "crystalloid", volume_ml: 500, status: "started" as const },
  { name: "normal_saline", entry: "crystalloid", volume_ml: 100, status: "completed" as const },
  { name: "dns", entry: "crystalloid", volume_ml: 500, status: "completed" as const },
  { name: "plasmalyte", entry: "crystalloid", volume_ml: 500, status: "completed" as const },
  { name: "glycine_1.5_%_irrigation", entry: "irrigation", volume_ml: 3000, status: "completed" as const },
];

export const OFFSETS_MIN = [0, 2, 5, 10];

export const POSITIONS = ENTRIES.position;
export const PROBLEMS = ["hypotension treated", "desaturation", "bronchospasm", "laryngospasm", "arrhythmia", "difficult airway", "high spinal", "suspected anaphylaxis", "other"];
/** "More": the surgical and line entries other than the buttons of the row. */
export const MORE_SURGICAL = ["insufflation_on", "insufflation_off", "cement", "clamp_on", "clamp_off", "closure_start"];
export const MORE_LINES = ["new_iv", "arterial_line_in", "central_line_in", "flush_or_sample", "transducer_zero", "cuff_moved"];

// ---- the drug tray ----------------------------------------------------------------------------------------------------

export type TrayItem = { name: string; dose: number; unit: string; entry?: string; /** The route of this item: the drug's own route unless the tray says otherwise (lignocaine 60 mg is IV). */ route?: Route; infusion?: boolean; /** A second drug given with the first (neostigmine with glycopyrrolate). */ also?: { name: string; dose: number; unit: string; entry?: string; route?: Route } };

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

const T = (name: string, dose: number, unit: string, extra: Partial<TrayItem> = {}): TrayItem => ({ name, dose, unit, entry: drugClass(name), route: drugOf(name)?.route ?? "iv", ...extra });
const DEX = (): TrayItem => T("dexmedetomidine", 0.5, "mcg_kg_h", { infusion: true });

export type TrayKey = "general" | "spinal" | "block";
/** Presets by technique, from the drugs billed from the theatres of EHRC and the ten paper records. The anaesthetists will correct them. */
export const TRAY_PRESETS: Record<TrayKey, TrayItem[]> = {
  general: [
    T("glycopyrrolate", 0.2, "mg"), T("midazolam", 1, "mg"), T("fentanyl", 100, "mcg"), T("propofol", 100, "mg"), T("rocuronium", 50, "mg"), T("atracurium", 25, "mg"),
    T("dexamethasone", 8, "mg"), T("ondansetron", 4, "mg"), T("paracetamol", 1, "g"), T("lignocaine", 60, "mg", { route: "iv" }), T("magnesium_sulphate", 1, "g"), T("diclofenac", 75, "mg"),
    T("sugammadex", 200, "mg"), T("neostigmine", 2.5, "mg", { also: { name: "glycopyrrolate", dose: 0.5, unit: "mg", entry: "anticholinergic", route: "iv" } }),
    T("mephentermine", 6, "mg"), T("ephedrine", 6, "mg"), T("phenylephrine", 100, "mcg"),
  ],
  spinal: [
    T("bupivacaine_heavy", 15, "mg"), T("midazolam", 1, "mg"), T("ondansetron", 4, "mg"), T("dexamethasone", 8, "mg"), T("mephentermine", 6, "mg"), T("ephedrine", 6, "mg"),
    T("phenylephrine", 100, "mcg"), T("atropine", 0.6, "mg"), T("paracetamol", 1, "g"), DEX(),
  ],
  block: [
    T("lignocaine", 100, "mg"), T("lignocaine_with_adrenaline", 100, "mg"), T("ropivacaine", 150, "mg"), T("bupivacaine", 50, "mg"), T("midazolam", 1, "mg"), DEX(),
    T("ondansetron", 4, "mg"), T("paracetamol", 1, "g"),
  ],
};

/** The tray of a case from its techniques: any general (and "combined") is general; else a spinal or epidural (CSE too) is the spinal tray; else the block and local tray. None confirmed: general. */
export function trayKeyOf(techniques: string[]): TrayKey {
  if (!techniques.length || techniques.some((item) => item === "general" || item === "combined")) return "general";
  if (techniques.some((item) => item === "spinal" || item === "epidural")) return "spinal";
  return "block";
}
export const trayLine = (item: TrayItem) => `${nameCap(item.name)} ${item.dose} ${unitLabel(item.unit)}`;

// ---- the vocabulary as one document (the endpoint) -------------------------------------------------------------------------

/** A short hash of a text (cyrb53, 14 hex digits): the same text always gives the same version. */
function hashOf(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/** The whole vocabulary, the page's and the handheld's one source. `version` is a hash of everything else. */
export function vocabulary() {
  const body = {
    drugs: DRUGS,
    drug_classes: DRUG_CLASSES,
    routes: ROUTES,
    trays: TRAY_PRESETS,
    tray_by_technique: Object.fromEntries(["general", "spinal", "epidural", "nerve block", "sedation", "local infiltration", "combined"].map((technique) => [technique, trayKeyOf([technique])])),
    infusions: INFUSIONS,
    gases: GASES,
    fluids: { presets: FLUID_PRESETS, quick: FLUID_QUICK, not_in_crystalloid_total: ["irrigation"] },
    events: ENTRIES,
    positions: POSITIONS,
    problems: PROBLEMS,
    techniques: [...TECHNIQUES],
    units: DRUG_UNITS,
    unit_labels: UNIT_LABEL,
    offsets_min: OFFSETS_MIN,
  };
  return { version: hashOf(JSON.stringify(body)), ...body };
}

// ---- the set-up options ----------------------------------------------------------------------------------------------

export const TECHNIQUES = ["general", "spinal", "epidural", "nerve block", "sedation", "local infiltration"] as const;
export type Technique = (typeof TECHNIQUES)[number];
export const AIRWAY_TYPES = ["none", "face mask", "nasal cannula", "simple oxygen mask", "non-rebreather mask", "laryngeal mask", "tracheal tube"] as const;
