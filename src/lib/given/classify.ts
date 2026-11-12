import { givenConfig } from "./config";
import { countOfChoice, jevAsk, type JevAnswer } from "./jev";
import { isCandidate, ruleVerdict } from "./rules";
import type { GivenCategory, GivenResult } from "./types";

/** The policy: Jev alone at P >= high, or the rules say yes and Jev is at P >= rule. */
export function decide(ruleYes: boolean, p: number): { given: boolean; source: "jev" | "rules+jev" } {
  if (p >= givenConfig.high()) return { given: true, source: "jev" };
  if (ruleYes && p >= givenConfig.rule()) return { given: true, source: "rules+jev" };
  return { given: false, source: "jev" };
}

/** The result for a sentence from Jev's answer: the count is read only when the sentence passes and the choice probability is high enough. */
export function fromAnswer(sentence: string, category: GivenCategory, answer: JevAnswer): GivenResult {
  const rule = ruleVerdict(sentence, category);
  const verdict = decide(rule.yes, answer.p);
  const result: GivenResult = { given: verdict.given, p: answer.p, ruleYes: rule.yes, source: verdict.source };
  if (category === "blood" && verdict.given) {
    const fromJev = answer.count && answer.count.p >= givenConfig.count() ? countOfChoice(answer.count.choice) : undefined;
    const count = fromJev ?? rule.count;
    if (count !== undefined) result.count = count;
  }
  return result;
}

/** What the word rules alone say. */
export function fromRules(sentence: string, category: GivenCategory): GivenResult {
  const rule = ruleVerdict(sentence, category);
  const result: GivenResult = { given: rule.yes, p: null, ruleYes: rule.yes, source: "rules-fallback" };
  if (rule.count !== undefined) result.count = rule.count;
  return result;
}

/**
 * Whether one sentence was given. A sentence with no word of the category is not given and is never sent. GIVEN_CLASSIFIER=rules, or a Jev error, uses the rules.
 * `signal` cuts the wait.
 */
export async function classify(sentence: string, category: GivenCategory, signal: AbortSignal = new AbortController().signal): Promise<GivenResult> {
  if (!isCandidate(sentence, category)) return { given: false, p: null, ruleYes: false, source: "rules-fallback" };
  if (givenConfig.classifier() === "rules") return fromRules(sentence, category);
  try {
    return fromAnswer(sentence, category, await jevAsk(sentence, category, signal));
  } catch {
    return fromRules(sentence, category);
  }
}
