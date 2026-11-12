// Policy thresholds. Set here, overridden by the environment.

const number = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return process.env[name]?.trim() && Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback;
};

export const givenConfig = {
  /** Jev alone decides at or above this P(yes). */
  high: () => number("GIVEN_JEV_HIGH", 0.9),
  /** A rules yes is kept when Jev is at or above this. */
  rule: () => number("GIVEN_JEV_RULE", 0.75),
  /** The count question is read only at or above this choice probability. */
  count: () => number("GIVEN_COUNT_P", 0.8),
  /** jev (default) or rules. */
  classifier: (): "jev" | "rules" => (process.env.GIVEN_CLASSIFIER?.trim().toLowerCase() === "rules" ? "rules" : "jev"),
  /** Candidates are sent in parallel batches of this size. */
  batch: 8,
  /** Total wait on a cold case before the rules answer for what is left. */
  waitMs: () => {
    const value = Number(process.env.GIVEN_WAIT_MS);
    return Number.isFinite(value) && value > 0 ? value : 6000;
  },
};

/** Part of every cache key: a changed threshold gives a new key. */
export const thresholdTag = () => `${givenConfig.high()}/${givenConfig.rule()}/${givenConfig.count()}`;
