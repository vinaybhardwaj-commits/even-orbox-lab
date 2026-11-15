import type { BeatSlot } from "@/lib/note-agent";

/**
 * Is this reply an answer to the question that was asked?
 *
 * A reply is filed under the asked element only when this says yes. A wrong filing puts filler in a note a surgeon signs; a missed
 * answer only costs a repeat, so every doubt answers no.
 *
 * Implementations are chosen by the env NOTE_ANSWER_CLASSIFIER: "jev" (the default when JEV_API_KEY is set), "rules" (the default otherwise), "model", or the name of any classifier added
 * with registerClassifier. "model" falls back to "rules" when the model route is absent, slow (2.5 s) or answers badly.
 */
export type AnswerVerdict = { answer: boolean; p: number };
export type AnswerElement = Pick<BeatSlot, "id" | "listen"> & { label?: string };
export type AnswerJudge = (question: string, element: AnswerElement, reply: string) => Promise<AnswerVerdict> | AnswerVerdict;

// ---- Shared guards ----------------------------------------------------------------------------------------------

const NUMBER_WORDS = "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|hundred|thousand|half|couple|few|ek|do|teen|char|paanch|das";
const TIME_REQUEST = new RegExp(`\\b(?:(?:\\d+|${NUMBER_WORDS})(?:\\s+(?:or\\s+(?:${NUMBER_WORDS}|\\d+)\\s+)?)(?:more\\s+)?(?:sec|secs|second|seconds|min|mins|minute|minutes|moment|moments|hour|hours))\\b`, "i");
/** A stall: a request for time or a put-off. Short words like these carry nothing for a note. */
const STALL: RegExp[] = [
  TIME_REQUEST,
  /\b(?:not now|never ?mind|forget it|ask (?:me )?(?:again|later)|remind me|come back (?:to|later))\b/i,
  /\b(?:i )?(?:don'?t|do not|dont) (?:know|remember|recall)\b/i,
  /\b(?:not sure|no idea|can'?t (?:say|recall|remember)|unsure|let me (?:check|think|see|ask|find)|i'?ll (?:check|find out|tell)|will check|check with|find out)\b/i,
  /\b(?:wait|hold on|hang on|one more thing|bear with|ruko|ruk(?:o|iye)|ek minute|abhi nahi|baad mein|thodi der)\b/i,
  /\b(?:pata nahi|nahi pata|nahin pata|not yet|not done|still (?:counting|checking|working|going|on)|yet to|nobody told)\b/i,
];
/** A request or an instruction to someone else: it names the element but answers nothing ("Ask Dr Rao.", "Yes please, suction.", "Carry on."). */
const REQUEST: RegExp[] = [
  /\bask (?!me\b)(?:dr|doctor|the|sister|sr|nurse|anaesth|resident|someone|anyone|them|him|her|rao|\p{L}+)/iu,
  /\b(?:please|plz|carry on|go ahead|go on|will tell you|can tell you|they measured|still counting)\b/i,
  /\b(?:suction|cautery|diathermy|irrigation|swab|gauze)\s+(?:please|now|on)\b|\bsister\b[^.]*\bplease\b/i,
];
/** Never an answer, whatever the question: the stalls, and any mention of later or of a moment. */
const DEFERRAL: RegExp[] = [...STALL, /\b(?:later|skip (?:it|this)|pass|leave it|come back|in a (?:bit|while)|(?:sec|second|minute|moment))\b/i];

/** The words, lower-case, without marks. */
const words = (text: string) => text.toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}'\s.]/gu, " ").replace(/\.(?=\s|$)/g, " ").split(/\s+/).filter(Boolean);

/** A stall (see above): a short reply that is one is dropped; it is not kept for the note. */
export function isStall(reply: string): boolean {
  return STALL.some((pattern) => pattern.test(reply));
}

export function isDeferral(reply: string): boolean {
  return DEFERRAL.some((pattern) => pattern.test(reply)) || isRequest(reply);
}

/** A request to staff or an instruction, not a statement about the case. */
export function isRequest(reply: string): boolean {
  return REQUEST.some((pattern) => pattern.test(reply));
}

/** Only digits and number words, with or without a dot: "Two.", "100", "about 3". */
export function isBareNumber(reply: string): boolean {
  const list = words(reply).filter((word) => !["about", "around", "approximately", "approx", "roughly", "only", "just", "like", "maybe", "nearly", "almost", "some", "the"].includes(word));
  return list.length > 0 && list.every((word) => /^\d+(?:[.,]\d+)?$/.test(word) || new RegExp(`^(?:${NUMBER_WORDS})$`).test(word) || word === "and");
}

// ---- The element each question is about -------------------------------------------------------------------------

type Profile = {
  /** A yes/no question: a bare yes or no answers it. */
  yesNo?: boolean;
  /** Words that belong to the element beyond its sheet's listen terms. */
  vocab?: string[];
  /** Replies that say "nothing" about the element. */
  none?: boolean;
  /** A quantity in these units answers it. */
  units?: RegExp;
  /** A person's name answers it. */
  people?: boolean;
  /** A short reply made only of capitalised words (a bare name) also answers it. Only for the surgeon-mode questions about one person. */
  lone?: boolean;
};

const YESNO_ELEMENTS = /^(?:drains?|packing_drain|implants?|specimens?|counts|complications|extra_procedure|ioc|spill|adhesions|calot|extraction)$/;
const PROFILES: { match: RegExp; profile: Profile }[] = [
  { match: /^(?:surgeon|assistant|anaesthetist)$/, profile: { people: true, none: true, lone: true, vocab: ["operated", "assisted", "scrub", "registrar", "resident", "fellow", "alone", "myself", "anaesthetist", "anesthetist"] } },
  { match: /^(?:blood_given|transfusion)$/, profile: { yesNo: true, none: true, units: /\b(?:units?|bags?|pints?|prbc|ml|mls)\b/i, vocab: ["transfused", "prbc", "packed cell", "red cell"] } },
  { match: /^(?:operation_times)$/, profile: { units: /\d\s*(?:am|pm|a\.m|p\.m|hrs?|hours?|o'clock)|\d{1,2}[:.]\d{2}|\d{3,4}\s*(?:to|till|until|-)/i } },
  { match: /^(?:surgeon_assistants)$/, profile: { people: true, vocab: ["assist", "assisted", "assisting", "scrub", "scrubbed", "nurse", "fellow", "resident", "registrar", "senior", "junior", "alone", "nobody", "no one", "tech", "technician"] } },
  { match: /^(?:anaesthesia|anaesthesia_airway)$/, profile: { vocab: ["ga", "ett", "lma", "tiva", "gas", "sedation", "sedated", "regional", "block", "tube", "tubed", "intubated", "supraglottic", "spinal", "epidural", "csea", "mac", "propofol", "sevoflurane", "isoflurane"] } },
  { match: /^(?:drains?|packing_drain)$/, profile: { yesNo: true, none: true, vocab: ["romovac", "tube drain", "redivac", "suction drain", "corrugated", "penrose", "icd"] } },
  { match: /^(?:implants?)$/, profile: { yesNo: true, none: true } },
  { match: /^(?:specimens?)$/, profile: { yesNo: true, none: true, vocab: ["histo", "sent", "tissue", "frozen section"] } },
  { match: /^(?:complications)$/, profile: { yesNo: true, none: true, vocab: ["uneventful", "smooth", "uncomplicated"] } },
  { match: /^(?:counts)$/, profile: { yesNo: true, vocab: ["correct", "tallied", "tally", "matched", "complete", "incorrect", "missing"] } },
  { match: /^(?:blood_loss)$/, profile: { none: true, units: /\b(?:ml|mls|cc|ccs|cubic|litre|litres|liter|liters|l|ltr)\b/i, vocab: ["minimal", "negligible", "insignificant", "trivial", "nil", "scant", "little", "bled"] } },
];

const profileOf = (id: string): Profile => PROFILES.find((entry) => entry.match.test(id))?.profile ?? (YESNO_ELEMENTS.test(id) ? { yesNo: true, none: true } : {});

const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasTerm = (text: string, term: string) => new RegExp(`\\b${escapeRe(term.toLowerCase())}${term.length <= 3 ? "\\b" : ""}`, "i").test(text);

/** The element's own words in the reply: its sheet's listen terms and the extra words a question about it brings. */
export function termHits(element: AnswerElement, text: string): number {
  const profile = profileOf(element.id);
  const lower = text.toLowerCase();
  return [...element.listen, ...(profile.vocab ?? [])].filter((term) => hasTerm(lower, term)).length;
}

const BARE_YES_NO = /^(?:yes|yeah|yep|yup|no|nope|none|nil|nahi|nahin|haan|han|ha|ji|correct|negative|nothing)$/;
const NEGATIVE_START = /^(?:no|nope|none|nil|nahi|nahin|nothing|nobody|negative)\b/i;
const AFFIRM_START = /^(?:yes|yeah|yep|yup|haan|han|ji|correct)\b/i;
const TITLE_NAME = /\b(?:dr|doctor|prof|professor|mr|mrs|ms|sister|sr|nurse|bhai)\.?\s+\p{L}{2,}/iu;
const CONNECTORS = new Set(["and", "&", "with", "aur", "plus", "or"]);

/**
 * Two or more names joined by "and": "Kulkarni and Iyer.". Speech to text capitalises mid-sentence words only when they are names, so
 * every word after the first must be capitalised too. One bare capitalised word ("Mehra.", but also "Shit." or "Suction.") is not
 * taken as a name here: the model can tell them apart, these rules cannot, and a miss only costs a repeat.
 */
function onlyNames(reply: string): boolean {
  const tokens = reply.replace(/[.,;:!?]+/g, " ").split(/\s+/).filter(Boolean);
  const names = tokens.filter((token) => !CONNECTORS.has(token.toLowerCase()));
  return tokens.length <= 6 && names.length >= 2 && names.every((token) => /^\p{Lu}\p{L}{2,}$/u.test(token));
}

// ---- Implementation: rules --------------------------------------------------------------------------------------

/**
 * Tightened rules, used alone or when the model route is absent. A reply is filed only on a strong hit: the element's own words,
 * a person's name for a question about people, a quantity in a unit the element expects, or a plain yes or no for a yes/no question
 * (or "none"/"nothing" for an element that can be absent). Time requests, deferrals and bare numbers are never answers.
 */
export const rulesAnswer: AnswerJudge = (_question, element, reply) => {
  const text = reply.trim();
  if (!text || isDeferral(text) || isBareNumber(text)) return { answer: false, p: 0 };
  const profile = profileOf(element.id);
  const plain = words(text);
  const bare = plain.join(" ");
  const hits = termHits(element, text);
  if (hits > 0 && !isRequest(text)) return { answer: true, p: 0.9 };
  if (profile.people && !isRequest(text) && (TITLE_NAME.test(text) || onlyNames(text))) return { answer: true, p: 0.85 };
  if (profile.lone && plain.length <= 4 && text.replace(/[.,;:!?]+/g, " ").split(/\s+/).filter(Boolean).every((token) => /^(?:\p{Lu}[\p{L}.]*|and|dr|aur)$/u.test(token))) return { answer: true, p: 0.8 };
  if (profile.units && /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|fifty|hundred|half|quarter)\b/i.test(text) && profile.units.test(text)) return { answer: true, p: 0.9 };
  if ((profile.yesNo || profile.none) && plain.length <= 3 && plain.every((word) => BARE_YES_NO.test(word) || ["not", "any", "all"].includes(word)) && BARE_YES_NO.test(plain[0])) {
    if (profile.yesNo || NEGATIVE_START.test(bare)) return { answer: true, p: 0.8 };
  }
  // "Yes, <something>" / "No, <something>" to a yes/no question: the something is the detail, not a stall (stalls were taken out above).
  // After a yes or no, only words about the element make it an answer ("Yes, one drain."); "Yes, go ahead." is not one.
  if (profile.yesNo && (NEGATIVE_START.test(bare) || AFFIRM_START.test(bare)) && (hits > 0 || /\d|\b(?:one|two|three|four|five|six|single|both|sides?|left|right|correct|sahi|theek|complete|done)\b/i.test(text))) return { answer: true, p: 0.7 };
  return { answer: false, p: 0.1 };
};

// ---- Implementation: model --------------------------------------------------------------------------------------

const TIMEOUT_MS = 2500;

const EXAMPLES: { kind: string; examples: string }[] = [
  { kind: "people", examples: `Q: Who assisted you? R: "Dr Mehra and Sister Anita." -> {"answer":true,"p":0.97}\nQ: Who assisted you? R: "Give me two minutes." -> {"answer":false,"p":0.01}\nQ: Who assisted you? R: "The wound was closed in layers." -> {"answer":false,"p":0.02}` },
  { kind: "yesno", examples: `Q: Did you leave a drain? R: "No drain." -> {"answer":true,"p":0.98}\nQ: Did you leave a drain? R: "No, wait." -> {"answer":false,"p":0.03}\nQ: Did you leave a drain? R: "Ask me later." -> {"answer":false,"p":0.01}` },
  { kind: "quantity", examples: `Q: What was the blood loss? R: "About 200 ml." -> {"answer":true,"p":0.98}\nQ: What was the blood loss? R: "Two." -> {"answer":false,"p":0.1}\nQ: What was the blood loss? R: "Closure was done with Vicryl." -> {"answer":false,"p":0.02}` },
  { kind: "text", examples: `Q: What anaesthesia was used? R: "GA with an oral tube." -> {"answer":true,"p":0.97}\nQ: What anaesthesia was used? R: "Hmm, okay, one more thing." -> {"answer":false,"p":0.01}\nQ: What anaesthesia was used? R: "Not now, I don't know." -> {"answer":false,"p":0.01}` },
];

const kindOf = (id: string, profile: Profile) => (profile.people ? "people" : profile.units ? "quantity" : profile.yesNo ? "yesno" : "text");

function modelPrompt(question: string, element: AnswerElement, reply: string) {
  const profile = profileOf(element.id);
  const kind = kindOf(element.id, profile);
  const terms = [...element.listen, ...(profile.vocab ?? [])].join(", ");
  const system = [
    "You are a strict gatekeeper for an operative note a surgeon will sign. A question was spoken to the surgeon; they replied.",
    "Decide whether the reply ANSWERS THAT QUESTION. Answer true only when the reply itself gives the fact asked for (including a plain yes/no to a yes/no question, or 'none'/'nil' when nothing applies).",
    "Answer false for: stalling or time requests (\"give me two minutes\", \"one second\"), deferrals (\"not now\", \"ask me later\", \"I don't know\", \"never mind\"), exclamations or swearing, requests to staff (\"suction please\"), words about a different part of the operation (dictation for another section), a bare number with no unit when a quantity was asked, and anything you have to guess at.",
    "When in doubt answer false: a wrong yes puts filler in a signed note, a wrong no only costs a repeat. Replies may be in English, Hindi or mixed.",
    "Reply with strict JSON only, no prose: {\"answer\":true|false,\"p\":number between 0 and 1, your probability that the reply is a real answer}.",
    "Examples:",
    EXAMPLES.find((item) => item.kind === kind)!.examples,
  ].join("\n");
  const prompt = `Question: ${question}\nThe question is about: ${element.label ?? element.id}\nWords that belong to that part of the note: ${terms}\nReply: ${JSON.stringify(reply)}`;
  return { system, prompt };
}

function parseVerdict(raw: string): AnswerVerdict | null {
  const match = raw.match(/\{[^{}]*\}/);
  if (!match) return null;
  try {
    const value = JSON.parse(match[0]) as { answer?: unknown; p?: unknown };
    if (typeof value.answer !== "boolean") return null;
    const p = typeof value.p === "number" && Number.isFinite(value.p) ? Math.min(1, Math.max(0, value.p)) : value.answer ? 0.5 : 0.5;
    return { answer: value.answer && p >= 0.6, p };
  } catch {
    return null;
  }
}

/** Where the model call goes. LLM_POOL_URL (an OpenAI-compatible gateway) with its token in LLM_POOL_TOKEN or the file LLM_POOL_TOKEN_FILE; else the AI gateway the lap flow uses. */
export function modelRoute(): "pool" | "gateway" | null {
  if (process.env.NOTE_ANSWER_MODEL_OFF === "1") return null;
  if (process.env.LLM_POOL_URL?.trim() && (process.env.LLM_POOL_TOKEN?.trim() || process.env.LLM_POOL_TOKEN_FILE?.trim())) return "pool";
  // A private case never goes to the AI gateway: the pool is its only route.
  if (!process.env.ORBOX_PRIVATE_CASES_DIR && (process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN)) return "gateway";
  return null;
}

let poolToken: Promise<string> | null = null;
async function poolKey() {
  poolToken ??= (async () => {
    const direct = process.env.LLM_POOL_TOKEN?.trim();
    if (direct) return direct;
    const { readFile } = await import("node:fs/promises");
    return (await readFile(process.env.LLM_POOL_TOKEN_FILE!.trim(), "utf8")).trim();
  })();
  return poolToken;
}

/** Spend counters for a bench run: calls and tokens as the gateway reports them. */
export const modelUse = { calls: 0, inTokens: 0, outTokens: 0, fallbacks: 0 };

/** One model call by the route of modelRoute(). Shared by the note answer, the Handover summary and the Case history. */
export async function askModel(system: string, prompt: string, signal: AbortSignal, options: { maxTokens?: number; caller?: string } = {}): Promise<string> {
  const maxTokens = options.maxTokens ?? 500;
  const route = modelRoute();
  if (route === "pool") {
    const base = process.env.LLM_POOL_URL!.trim().replace(/\/+$/, "");
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${await poolKey()}`, "x-llm-pool-caller": options.caller ?? "orbox-note-answer" },
      body: JSON.stringify({
        model: process.env.NOTE_ANSWER_MODEL?.trim() || "sonnet",
        max_tokens: maxTokens,
        messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
      }),
    });
    if (!response.ok) throw new Error(`model route ${response.status}`);
    const data = (await response.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    modelUse.calls += 1;
    modelUse.inTokens += data.usage?.prompt_tokens ?? 0;
    modelUse.outTokens += data.usage?.completion_tokens ?? 0;
    return data.choices?.[0]?.message?.content ?? "";
  }
  // The AI gateway the lap flow already uses (the same client as the gap-question call in the note route).
  const { generateText } = await import("ai");
  const result = await generateText({ model: process.env.NOTE_ANSWER_MODEL?.trim() || "openai/gpt-5.6-sol-fast", system, prompt, abortSignal: signal, maxOutputTokens: maxTokens });
  modelUse.calls += 1;
  return result.text;
}

/** One strict-JSON call, 2.5 s at most. Null when the route is absent, slow, refused or the answer is not the JSON asked for. */
export async function modelVerdict(question: string, element: AnswerElement, reply: string): Promise<AnswerVerdict | null> {
  if (!modelRoute()) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const { system, prompt } = modelPrompt(question, element, reply);
    const verdict = parseVerdict(await askModel(system, prompt, controller.signal));
    if (!verdict) modelUse.fallbacks += 1;
    return verdict;
  } catch (error) {
    modelUse.fallbacks += 1;
    if (process.env.NOTE_ANSWER_DEBUG === "1") console.error("note answer model:", error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The model decides; no route, a timeout or an unreadable answer falls back to the rules. */
export const modelAnswer: AnswerJudge = async (question, element, reply) => {
  const text = reply.trim();
  // These are never answers; no call is spent on them.
  if (!text || isDeferral(text) || isBareNumber(text)) return { answer: false, p: 0 };
  return (await modelVerdict(question, element, reply)) ?? rulesAnswer(question, element, reply);
};


// ---- Implementation: jev ------------------------------------------------------------------------------------------

/** The TypeSafe Jev API (contract from the even-jev MCP source): POST {state, model, questions} with a Bearer key; answers[id].noul is P(yes). */
const JEV_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
/** Wording w3 (jev-prompts-answer.json). */
const JEV_W3 = {
  type: "noul",
  instructions: "Is the reply a direct answer to the question for the named element?",
  criteria: {
    true: "The reply states a value or choice that answers the question for the named element, including 'none', 'same as before', or a correction.",
    false: "The reply is filler, a delay, a deferral, a time request, swearing, silence, a remark, or content that belongs to a different note element.",
  },
} as const;
const JEV_THRESHOLD = 0.9;

/** Spend counters for a bench run. */
export const jevUse = { calls: 0, fallbacks: 0, inTokens: 0, outTokens: 0 };

/** P(yes) from Jev, or null when the key is absent, the call is slow (2.5 s), refused or malformed. The key stays on the server. */
export async function jevVerdict(question: string, element: AnswerElement, reply: string): Promise<AnswerVerdict | null> {
  const key = process.env.JEV_API_KEY?.trim();
  if (!key) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(JEV_ENDPOINT, {
      method: "POST",
      signal: controller.signal,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ state: { question, element: element.id, reply }, model: "jev-latest", questions: { w3: JEV_W3 } }),
    });
    if (!response.ok) throw new Error(`jev ${response.status}`);
    const data = (await response.json()) as { answers?: Record<string, { type?: string; noul?: number }>; usage?: { input_tokens?: number; output_tokens?: number } };
    const answer = data.answers?.w3;
    if (answer?.type !== "noul" || typeof answer.noul !== "number" || !Number.isFinite(answer.noul)) throw new Error("jev shape");
    jevUse.calls += 1;
    jevUse.inTokens += data.usage?.input_tokens ?? 0;
    jevUse.outTokens += data.usage?.output_tokens ?? 0;
    return { answer: answer.noul >= JEV_THRESHOLD, p: answer.noul };
  } catch {
    jevUse.fallbacks += 1;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Jev decides; no key, a timeout or an error falls back to the rules. */
export const jevAnswer: AnswerJudge = async (question, element, reply) => {
  const text = reply.trim();
  if (!text || isDeferral(text) || isBareNumber(text)) return { answer: false, p: 0 };
  return (await jevVerdict(question, element, reply)) ?? rulesAnswer(question, element, reply);
};

// ---- Choosing -----------------------------------------------------------------------------------------------------

const registry = new Map<string, AnswerJudge>([["rules", rulesAnswer], ["model", modelAnswer], ["jev", jevAnswer]]);

/** Add another classifier under a name; NOTE_ANSWER_CLASSIFIER=<name> then selects it. */
export function registerClassifier(name: string, judge: AnswerJudge) {
  registry.set(name, judge);
}

export function classifierName(): string {
  const name = process.env.NOTE_ANSWER_CLASSIFIER?.trim().toLowerCase() || (process.env.JEV_API_KEY?.trim() ? "jev" : "rules");
  return registry.has(name) ? name : "rules";
}

export async function isAnswer(question: string, element: AnswerElement, reply: string): Promise<AnswerVerdict> {
  const judge = registry.get(classifierName()) ?? rulesAnswer;
  try {
    return await judge(question, element, reply);
  } catch {
    return rulesAnswer(question, element, reply);
  }
}
