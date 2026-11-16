import type { StepInput } from "./guard";

// The one request to the model. It is built from step inputs only (film observations and processed room sentences): the function takes no note field,
// so no text of the hospital's operative note can reach the model.

export const STEPS_SYSTEM = [
  "You write the Steps part of an operative note, from numbered observations of one operation: film observations (F) and sentences spoken in the theatre (H), each with its time.",
  "Return only a JSON array, no prose. Each element: {\"ref\": \"<the number of the observation, for example F12>\", \"text\": \"<one sentence>\"}. At most 10 elements, in time order, each made from exactly one observation, named by its ref.",
  "Write each sentence in the past tense, active voice, plain words, 20 words at most. Use only what the observation says. Never add a number, a drug name, a side, an organ or a diagnosis that the observation does not hold.",
  "Give no advice, no instruction and no order. Never write about missing data, about what is not visible, about the record or about the film itself. Skip an observation that says nothing of the operation.",
].join(" ");

export type StepsRequest = { system: string; prompt: string };

const clockOf = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); const pad = (n: number) => String(n).padStart(2, "0"); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`; };

/** The request for the step lines. `inputs` are the only text it holds. */
export function buildStepsRequest(inputs: StepInput[]): StepsRequest {
  const lines = inputs.map((input) => `[${input.ref}] ${clockOf(input.t_ms)} ${input.source === "FILM" ? "film" : "room"}: ${input.text}`);
  return { system: STEPS_SYSTEM, prompt: `Observations:\n${lines.join("\n")}` };
}
