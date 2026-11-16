import type { CasePack } from "@/lib/case-types";
import { englishText, hasKinds, isClinical } from "@/lib/transcript";
import type { StepInput } from "./guard";

// What the model may read for the Steps: film observations and processed room sentences. Nothing of the record, the note seed or the family summary.

/** One film claim as the PeskaVLP check writes it (film-claims.json). Times are seconds from the start of the clip the claim is made on. */
export type FilmClaim = { claim_id: string; t_rel_start_s: number; t_rel_end_s?: number; text: string; source?: string; peska?: { verdict?: string } };

const MAX_FILM = 60;
const MAX_HEARD = 40;

const spread = <T,>(items: T[], max: number): T[] => (items.length <= max ? items : Array.from({ length: max }, (_, i) => items[Math.round((i * (items.length - 1)) / (max - 1))]));

/**
 * The inputs for the step lines.
 * Film: the claims of the check when there are any (a claim PeskaVLP rejected is left out and counted; a claim of another source than the film caption is never read),
 * else the captions of the pack, which carry no verdict and are used as film lines. Heard: clinical sentences of the room, in English.
 */
export function collectStepInputs(pack: CasePack, claims: FilmClaim[] | null): { inputs: StepInput[]; leftOut: number; skipped: number; filmCount: number; heardCount: number } {
  let leftOut = 0;
  let skipped = 0;
  const film: { t_ms: number; text: string }[] = [];
  if (claims && claims.length) {
    for (const claim of claims) {
      if (claim.source !== "qwen_caption") { skipped += 1; continue; }
      if (claim.peska?.verdict === "reject") { leftOut += 1; continue; }
      const clip = pack.clips.find((item) => item.media_filename && claim.claim_id.startsWith(`${item.media_filename.replace(/\.[^.]+$/, "")}-c`));
      if (!clip || typeof claim.text !== "string" || !claim.text.trim()) continue;
      film.push({ t_ms: clip.t_start + Math.round(claim.t_rel_start_s * 1000), text: claim.text.trim() });
    }
  } else {
    for (const cue of pack.captions?.cues ?? []) if (cue.text.trim()) film.push({ t_ms: cue.t_start, text: cue.text.trim() });
  }
  const lines = pack.transcript ?? [];
  const heard = (hasKinds(lines) ? lines.filter(isClinical) : lines)
    .map((line) => ({ t_ms: line.t_rel_ms, text: englishText(line).trim() }))
    .filter((line) => line.text.length > 0);
  const chosenFilm = spread(film.sort((a, b) => a.t_ms - b.t_ms), MAX_FILM);
  const chosenHeard = spread(heard.sort((a, b) => a.t_ms - b.t_ms), MAX_HEARD);
  const inputs: StepInput[] = [
    ...chosenFilm.map((item, i) => ({ ref: `F${i + 1}`, t_ms: item.t_ms, source: "FILM" as const, text: item.text })),
    ...chosenHeard.map((item, i) => ({ ref: `H${i + 1}`, t_ms: item.t_ms, source: "HEARD" as const, text: item.text })),
  ];
  return { inputs, leftOut, skipped, filmCount: film.length, heardCount: heard.length };
}
