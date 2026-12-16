import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { filmFrames, type FilmSource } from "./frames";

/**
 * The only module that asks a model a question about the film. Today it sends three still frames (the one at the playhead and the ones
 * 5 s before and after) with the question, through the pool. When a native-video model takes over, only this file changes: the input
 * and the output below stay as they are.
 */
export type NarratorInput = {
  packId: string;
  /** The clip at the playhead: where its picture comes from, its masks and its length. */
  clip: FilmSource & { lengthS: number };
  /** The playhead as a second of the clip. */
  second: number;
  question: string;
  /** The captions of this clip, in clip seconds. */
  captions: { from: number; to: number; text: string }[];
  /** Case facts as plain lines. The first is not the operation: the booked operation goes in `booked`. */
  facts: string[];
  booked: string;
};
export type NarratorOutput = {
  /** The answer. A film time inside it is written {s=<clip second>}. */
  text: string;
  /** The film seconds the answer cites, inside the clip. */
  cited: number[];
  /** False when neither the frames nor the captions hold the answer: the text is then NOT_IN_FILM. */
  shows: boolean;
};

export const NOT_IN_FILM = "Not in this film.";
export const MODEL_DOWN_LINE = "Questions about the film need the model.";
const MODEL = () => process.env.FILM_NARRATOR_MODEL?.trim() || "claude-sonnet-5-5";
/** Output limit of the first call, and of the one retry when the first answer was cut. */
const MAX_TOKENS = 1200;
const RETRY_TOKENS = 2000;
const SHORT_LINE = "Answer in at most 3 sentences.";

const SYSTEM = [
  "You answer a doctor's question about one moment of a silent operating-theatre film. You see up to three still frames, each labelled with its second in the clip, and the captions of the clip with their seconds.",
  "Rules:",
  "- Describe only what the picture shows. Name the instrument, the tissue and the action only when you see them.",
  "- The booked operation is given only as a stub. If the stub and the picture differ, go with the picture and say so in one short sentence. An unusual method inside the booked operation is not a different operation.",
  "- Never name an organ, a step or a landmark that the frames do not show.",
  "- Never write that a person said something. Give no order, no advice and no opinion on what to do. No hedge words (may, might, appears, seems, possibly, likely).",
  "- If a caption in the window holds the answer, answer from the caption and cite its second.",
  "- Write a film second only as {s=<second>} (for example {s=12}), once for each moment you cite. Never write the word second with a number. Use only seconds of this clip. Short plain sentences, at most 60 words in all.",
  '- If neither the frames nor the captions hold the answer, set "shows" to false and "answer" to exactly: Not in this film.',
  'Reply with JSON only: {"answer":"...","shows":true}',
].join("\n");

const ADVICE = /\b(should|must|recommend|recommended|advise|advised|suggest|suggested|consider|ought)\b/i;

function usageLog(line: string) {
  const dir = process.env.ORBOX_NOTE_STORE_DIR?.trim();
  if (!dir) return Promise.resolve();
  return mkdir(dir, { recursive: true, mode: 0o700 }).then(() => appendFile(join(dir, "film-usage.log"), `${line}\n`, { mode: 0o600 })).catch(() => undefined);
}

let tokenText: Promise<string> | null = null;
const poolToken = () => (tokenText ??= (async () => {
  const direct = process.env.LLM_POOL_TOKEN?.trim();
  if (direct) return direct;
  const { readFile } = await import("node:fs/promises");
  return (await readFile(process.env.LLM_POOL_TOKEN_FILE!.trim(), "utf8")).trim();
})());

/** True when the pool route is set. A film frame goes to the pool only, never to another host. */
export const narratorReady = () => process.env.NOTE_ANSWER_MODEL_OFF !== "1" && Boolean(process.env.LLM_POOL_URL?.trim() && (process.env.LLM_POOL_TOKEN?.trim() || process.env.LLM_POOL_TOKEN_FILE?.trim()));

const clockOf = (seconds: number) => `${Math.round(seconds * 10) / 10}`;

/** One question about the film, answered from the picture. Null when the model is down or its reply cannot be read. */
export async function narrateFilm(input: NarratorInput): Promise<NarratorOutput | null> {
  if (!narratorReady()) return null;
  const frames = await filmFrames(input.packId, input.clip, input.second, input.clip.lengthS);
  if (!frames.length) return null;
  const window = input.captions.filter((cue) => cue.to >= input.second - 10 && cue.from <= input.second + 10);
  const shown = window.length ? window : input.captions;
  const content: unknown[] = [{
    type: "text",
    text: [
      `Booked operation and site (stub): ${input.booked || "not given"}`,
      ...input.facts.map((fact) => `Case fact: ${fact}`),
      `Clip length: ${clockOf(input.clip.lengthS)} seconds. The doctor is at second ${clockOf(input.second)}.`,
      `Captions of this clip:\n${shown.length ? shown.map((cue) => `${clockOf(cue.from)}-${clockOf(cue.to)} s: ${cue.text}`).join("\n") : "none"}`,
      `Question: ${input.question}`,
      `${frames.length} frames follow.`,
    ].join("\n"),
  }];
  for (const frame of frames) {
    content.push({ type: "text", text: `Second ${clockOf(frame.second)}:` });
    content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${frame.jpeg.toString("base64")}` } });
  }
  content.push({ type: "text", text: "Answer now. JSON only." });

  const base = process.env.LLM_POOL_URL!.trim().replace(/\/+$/, "");
  const model = MODEL();
  // One call: the pool can refuse or drop it, so it is tried twice. Null only when the pool gave no answer at all.
  const callPool = async (maxTokens: number, extra: string | null) => {
    const body = extra ? content.map((part, index) => (index === content.length - 1 ? { type: "text", text: `${extra} Answer now. JSON only.` } : part)) : content;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(`${base}/chat/completions`, {
          method: "POST",
          signal: AbortSignal.timeout(60000),
          headers: { "content-type": "application/json", authorization: `Bearer ${await poolToken()}`, "x-llm-pool-caller": "orbox-film-question" },
          body: JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: body }] }),
        });
        if (!response.ok) continue;
        const data = (await response.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
        const text = data.choices?.[0]?.message?.content ?? "";
        // One usage line per call: model, tokens, pack, film second. No question text and no answer text.
        await usageLog(`${new Date().toISOString()} model=${model} in=${data.usage?.prompt_tokens ?? 0} out=${data.usage?.completion_tokens ?? 0} pack=${input.packId} second=${Math.round(input.second)}`);
        if (!text.trim()) continue;
        const cut = data.choices?.[0]?.finish_reason === "length" || data.choices?.[0]?.finish_reason === "max_tokens";
        return { text, cut };
      } catch {
        continue;
      }
    }
    return null;
  };
  let got = await callPool(MAX_TOKENS, null);
  // An answer that was cut is an answer: ask once more with more room and a short form.
  if (got?.cut) got = (await callPool(RETRY_TOKENS, SHORT_LINE)) ?? got;
  if (!got) return null;
  const reply = got.text;

  let parsed: { answer?: unknown; shows?: unknown } | null = null;
  const found = /\{[\s\S]*\}/.exec(reply);
  if (found) { try { parsed = JSON.parse(found[0]); } catch { parsed = null; } }
  if (!parsed || typeof parsed.answer !== "string") {
    // A reply cut twice: the whole sentences that came through are the answer.
    const part = /"answer"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(reply)?.[1]?.replace(/\\"/g, '"').replace(/\\n/g, " ");
    const whole = part ? part.slice(0, part.search(/[.!?](?=[^.!?]*$)/) + 1) : "";
    if (!whole) return null;
    parsed = { answer: whole, shows: true };
  }
  const answer = String(parsed.answer).trim();
  if (parsed.shows === false || !answer || answer.replace(/\.$/, "").toLowerCase() === NOT_IN_FILM.replace(/\.$/, "").toLowerCase()) return { text: NOT_IN_FILM, cited: [], shows: false };

  // Film times inside the clip only; one that is outside is dropped. No sentence that gives an order or advice stays.
  const inside = (value: number) => Number.isFinite(value) && value >= 0 && value <= input.clip.lengthS;
  const sentences = answer.split(/(?<=[.!?])\s+/).filter((sentence) => !ADVICE.test(sentence));
  let text = sentences.join(" ").replace(/\b(?:at |in )?seconds? (\d+(?:\.\d+)?)\b/gi, "{s=$1}").replace(/\{s=([0-9]+(?:\.[0-9]+)?)\}/g, (whole, value: string) => (inside(Number(value)) ? `{s=${Math.round(Number(value))}}` : ""));
  text = text.replace(/\s{2,}/g, " ").trim();
  if (!text) return { text: NOT_IN_FILM, cited: [], shows: false };
  let cited = [...text.matchAll(/\{s=(\d+)\}/g)].map((match) => Number(match[1]));
  if (!cited.length) {
    const own = Math.min(Math.round(input.second), Math.floor(input.clip.lengthS));
    text = `${text} {s=${own}}`;
    cited = [own];
  }
  return { text, cited: [...new Set(cited)], shows: true };
}
