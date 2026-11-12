// Types shared by the page and the server. No node imports: the wanderer reads these in the browser.

export type GivenCategory = "drug" | "blood" | "lab";

/** Why a sentence was decided the way it was. "rules-fallback": Jev was not asked or did not answer. */
export type GivenSource = "jev" | "rules+jev" | "rules-fallback";

export type GivenResult = {
  given: boolean;
  /** Jev's P(yes); null when Jev did not answer. */
  p: number | null;
  ruleYes: boolean;
  source: GivenSource;
  /** Red cell units read from Jev's count question (blood only), when the sentence passed and the choice probability was high enough. */
  count?: number;
};

/** What a pack carries to the client: only sentences Jev decided, keyed by givenKey. A missing key means the rules decide. */
export type GivenMap = Record<string, { given: boolean; count?: number }>;

export const givenKey = (category: GivenCategory, sentence: string) => `${category}\u0001${sentence}`;
