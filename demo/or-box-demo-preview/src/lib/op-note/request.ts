import type { StepInput } from "./guard";

// The one request to the model. It is built from step inputs only (film observations and processed room sentences): the function takes no note field,
// so no text of the hospital's operative note can reach the model.

export const STEPS_SYSTEM = [
  "You write the Steps part of an operative note, from numbered observations of one operation: film observations (F) and sentences spoken in the theatre (H), each with its time.",
  "Return only a JSON array, no prose. Each element: {\"ref\": \"<the number of the observation, for example F12>\", \"kind\": \"<only for an H observation>\", \"text\": \"<one sentence>\"}. At most 10 elements from the film observations (F) and, apart from them, at most 6 elements from the room sentences (H), in time order, each made from exactly one observation, named by its ref.",
  "Film observations (F): write one plain sentence in the past tense, active voice. For a room sentence (H) first set kind: order (someone told someone to do it), plan (someone said they will or want to do it), question (someone asked), report (someone stated a finding or a state), done (only a clear statement that the act was done to this patient in this operation), or to_patient (speech to the patient: 'open your eyes', 'take a deep breath'). A room sentence may be a mistake of speech-to-text: when in doubt choose the weaker kind.",
  "For kind order, plan and question the text is a short fragment that names what was ordered, planned or asked (\"the bougie\", \"antibiotic 1 gram\", \"the left side\") and is never written as a completed act: no past tense, no 'gave', no 'placed'. A dose or volume in an order or plan is an ordered dose, not a given dose. For kind report the text states the finding or state. Only kind done is written as an act in the past tense.",
  "Copy the words of the observation: every word of 4 letters or more in your sentence must be a word of that observation (you may change the tense of a verb, drop words, and use the, a, was, were, with, and). Do not swap a word for a synonym. Write every number beside the unit it has there, in digits. Never add a number, a drug name, a side, an organ or a diagnosis. 20 words at most.",
  "Give no advice, no instruction and no order. Never write about missing data, about what is not visible, about the record or about the film itself. Skip an observation that says nothing of the operation.",
].join(" ");

export type StepsRequest = { system: string; prompt: string };

const clockOf = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); const pad = (n: number) => String(n).padStart(2, "0"); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`; };

/** The request for the step lines. `inputs` are the only text it holds. */
export function buildStepsRequest(inputs: StepInput[], refused?: string): StepsRequest {
  const lines = inputs.map((input) => `[${input.ref}] ${clockOf(input.t_ms)} ${input.source === "FILM" ? "film" : "room"}: ${input.text}`);
  return { system: STEPS_SYSTEM, prompt: `Observations:\n${lines.join("\n")}${refused ? `\n\nYour last reply was refused: ${refused}. Write it again, copying the words of each observation.` : ""}` };
}
