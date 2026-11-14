/**
 * The one small table that says which kind an order line is: drug name (generic and common Indian brand names) to kind, and the words a doctor asks with.
 * A drug that is not in this table is not classed: it never answers a question about a kind. The owner checks this table.
 */
export type DrugKind = "antibiotic" | "pain" | "anticoagulant" | "antiseizure" | "antacid" | "anti-sickness" | "fluids" | "position" | "nbm" | "diet";

export const KIND_NAMES: Record<DrugKind, string> = {
  antibiotic: "antibiotic", pain: "pain medicine", anticoagulant: "blood thinner", antiseizure: "anti-seizure medicine", antacid: "antacid", "anti-sickness": "anti-sickness medicine", fluids: "fluids", position: "position", nbm: "nil by mouth", diet: "diet",
};

/** Names in an order line, lower case; a name matches from the start of a word ("cef" is not a name, "cefuroxime" is). */
export const KIND_DRUGS: Record<DrugKind, string[]> = {
  antibiotic: ["cefuroxime", "ceftriaxone", "cefotaxime", "cefazolin", "cefoperazone", "cefixime", "cephalexin", "cefpodoxime", "amoxicillin", "amoxycillin", "clavulanate", "augmentin", "ampicillin", "piperacillin", "tazobactam", "penicillin", "cloxacillin", "gentamicin", "amikacin", "vancomycin", "teicoplanin", "meropenem", "imipenem", "ertapenem", "azithromycin", "clarithromycin", "erythromycin", "doxycycline", "metronidazole", "clindamycin", "ciprofloxacin", "levofloxacin", "ofloxacin", "moxifloxacin", "linezolid", "cotrimoxazole", "co-trimoxazole", "nitrofurantoin", "colistin", "antibiotic", "antibiotics",
    "supacef", "monocef", "taxim", "zocef", "ceftum", "cefoxim", "mega-cv", "megacv", "clavam", "moxikind", "novamox", "mox ", "azee", "zithromax", "flagyl", "metrogyl", "cifran", "ciplox", "levoflox", "tazo", "pipzo", "magnex", "sulbactam", "meronem", "merokind", "zyvox", "vancocin", "gentamycin", "amikacin"],
  pain: ["paracetamol", "acetaminophen", "tramadol", "diclofenac", "ketorolac", "ibuprofen", "naproxen", "aceclofenac", "nimesulide", "etoricoxib", "morphine", "fentanyl", "pethidine", "buprenorphine", "tapentadol", "pregabalin", "gabapentin", "analgesic", "analgesia", "painkiller", "pca",
    "combiflam", "crocin", "calpol", "dolo", "tramazac", "ultracet", "voveran", "voltaren", "dynapar", "toradol", "ketorol", "brufen", "zerodol", "nise", "sumo", "lyrica", "gabapin", "pacimol", "febrinil"],
  anticoagulant: ["enoxaparin", "heparin", "dalteparin", "fondaparinux", "warfarin", "acenocoumarol", "rivaroxaban", "apixaban", "dabigatran", "clexane", "lovenox", "fraxiparine", "nadroparin", "xarelto", "eliquis", "acitrom", "anticoagulant", "anticoagulation", "dvt prophylaxis", "ecosprin", "clopidogrel", "aspirin", "clopilet", "plavix", "deplatt"],
  antiseizure: ["levetiracetam", "leviteracetam", "levipil", "levera", "keppra", "phenytoin", "eptoin", "dilantin", "valproate", "valproic", "epilex", "carbamazepine", "tegretol", "oxcarbazepine", "lacosamide", "lacoset", "clobazam", "frisium", "phenobarbitone", "phenobarbital", "topiramate", "anticonvulsant", "antiepileptic", "anti-epileptic", "antiseizure", "anti-seizure"],
  antacid: ["pantoprazol", "pantaprozol", "pantaproazol", "pantoprozol", "pantaprazol", "pan ", "pantop", "pantocid", "omeprazole", "omez", "esomeprazole", "nexpro", "nexium", "rabeprazole", "razo", "ranitidine", "rantac", "famotidine", "famocid", "antacid", "gelusil", "digene", "mucaine", "sucralfate", "sucral", "proton pump"],
  "anti-sickness": ["ondansetron", "ondem", "emeset", "anti-sickness", "antiemetic", "anti-emetic", "antisickness"],
  fluids: ["iv fluid", "iv fluids", "fluids", "normal saline", " ns ", "ringer", "ringer lactate", " rl ", "dextrose", "dns", "isolyte", "plasmalyte", "saline", "100 ml ns", "ml ns", "ml rl"],
  position: ["head up", "head-up", "head end", "head elevation", "propped", "position", "supine", "lateral", "prone", "elevate", "elevation", "sitting up", "semi-recumbent", "semi recumbent", "fowler", "limb up", "leg up", "keep the leg"],
  nbm: ["nil by mouth", "nothing by mouth", "npo", "nbm", "nil per oral", "nil orally", "nil oral", "no oral", "keep fasting", "fasting"],
  diet: ["diet", "soft diet", "liquid diet", "sips", "oral feeds", "oral feed", "feeds", "ryles", "ryle's", "ng feed", "allowed orally", "allow orally", "start orally", "oral intake", "clear liquids", "light diet", "normal diet"],
};

/** The words a doctor asks with for each kind. */
export const KIND_ASKS: Record<DrugKind, RegExp> = {
  antibiotic: /\bantibiotics?\b|\banti-?microbials?\b/i,
  pain: /\bpain ?(?:medicines?|medications?|killers?|relief|control|drugs?|tablets?)\b|\bpainkillers?\b|\banalges\w*|\banalgesics?\b|\bwhat for pain\b|\bfor (?:the )?pain\b/i,
  anticoagulant: /\bblood.?thinners?\b|\banti-?coagula\w+|\bthinners?\b|\bdvt\b|\bclot prophylaxis\b|\bheparin\b/i,
  antiseizure: /\banti-?seizure\w*|\banti-?epileptic\w*|\banti-?convulsants?\b|\bseizure (?:medicines?|medications?|drugs?|tablets?|prophylaxis|cover)\b|\bfits? (?:medicines?|medications?|prophylaxis)\b/i,
  antacid: /\bantacids?\b|\bacid (?:blockers?|reducers?|suppress\w*|medicines?)\b|\bgastric (?:protection|medicines?)\b|\bppi\b|\bulcer (?:prophylaxis|medicines?)\b/i,
  "anti-sickness": /\banti-?sickness\b|\banti-?emetics?\b|\bvomiting\b|\bnausea\b|\bsick(?:ness)? (?:medicines?|medications?|tablets?)\b/i,
  fluids: /\b(?:iv|intravenous|drip)?\s*fluids?\b|\bsaline\b|\bdrip\b/i,
  position: /\b(?:head|body|patient|leg|limb)? ?positions?\b|\bhead (?:up|elevat\w*)\b|\bpositioned\b|\bhow (?:should|is|to) .{0,20}(?:lie|positioned|nursed)\b/i,
  nbm: /\bnil by mouth\b|\bnothing by mouth\b|\bnpo\b|\bnbm\b/i,
  diet: /\bdiet\b|\bfeeds?\b|\bwhen (?:can|may|will) .{0,25}\b(?:eat|drink|feed)\b|\boral intake\b/i,
};

/** The kind words alone are fluff for the drug-style kinds; position, nil by mouth and diet need the time after surgery in the question. */
export const NEEDS_ORDER_WORDS: DrugKind[] = ["position", "nbm", "diet", "fluids"];

const padded = (line: string) => ` ${line.toLowerCase().replace(/[^a-z0-9.+\- ]+/g, " ")} `;

/** True when the order line holds a name of this kind. */
export function lineIsKind(line: string, kind: DrugKind): boolean {
  const text = padded(line);
  return KIND_DRUGS[kind].some((name) => (name.startsWith(" ") || name.endsWith(" ") ? text.includes(name) : new RegExp(`(?:^|[^a-z])${name.replace(/[.+\-]/g, "\\$&")}`).test(text)));
}

/** The kinds a question asks for, in the order of the table. */
export function kindsAsked(question: string): DrugKind[] {
  return (Object.keys(KIND_ASKS) as DrugKind[]).filter((kind) => KIND_ASKS[kind].test(question));
}
