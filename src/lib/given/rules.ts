import { DRUGS, LAB, BLOOD_PRODUCT, BLOOD_CONTAINER, givenBlood, givenDrug, labsSent, type Unit } from "../wanderer";
import type { GivenCategory } from "./types";

// The word rules (wanderer.ts), applied to one spoken sentence alone.

const one = (text: string): Unit[] => [{ text, source: "heard", t: null }];

/** Whether the word rules call this sentence a drug / blood / lab given. The count is the rules' unit count (blood). */
export function ruleVerdict(sentence: string, category: GivenCategory): { yes: boolean; count?: number } {
  const units = one(sentence);
  if (category === "drug") return { yes: DRUGS.some((drug) => givenDrug(units, drug.key) !== null) };
  if (category === "blood") {
    const found = givenBlood(units);
    return found ? { yes: true, count: found.value } : { yes: false };
  }
  return { yes: labsSent(units) !== null };
}

const PRESSOR_WORDS = /\b(?:pressors?|inotropes?|vasopressors?)\b/i;
const TRANSFUSE = /\btransfus\w*/i;
/** Lab words beyond the rules' own (which Jev reads in other wording): a gas, a pH, the electrolytes by name, a sample. */
const LAB_WORDS = /\b(?:gas(?:es)?|ph|potassium|sodium|calcium|glucose|creatinine|act|teg|samples?|bloods?\s+(?:test|report|sent|work))\b/i;

/** Only a sentence with a word of the category is ever sent to Jev. */
export function isCandidate(sentence: string, category: GivenCategory): boolean {
  if (category === "drug") return DRUGS.some((drug) => drug.name.test(sentence)) || PRESSOR_WORDS.test(sentence);
  if (category === "blood") return BLOOD_PRODUCT.test(sentence) || BLOOD_CONTAINER.test(sentence) || TRANSFUSE.test(sentence);
  return LAB.test(sentence) || LAB_WORDS.test(sentence);
}

export const CATEGORIES: GivenCategory[] = ["drug", "blood", "lab"];
