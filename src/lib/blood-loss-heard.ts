import type { CasePack } from "./case-types";
import { buildCandidates, recordFacts, resolveSheet } from "./note-agent/extras";
import { parseEblMl, type RiskContext } from "./risk";
import type { BloodEntry } from "./blood-loss";

/**
 * The time of the latest figure heard in the room and the other distinct figures heard before it, for the details row of the four sources.
 * Kept apart from blood-loss.ts (which the risk code imports) because it reads the note agent's speech candidates.
 */
export function withHeardDetails(pack: CasePack, context: Pick<RiskContext, "spoken">, entries: BloodEntry[]): BloodEntry[] {
  const latest = parseEblMl(context.spoken);
  const resolved = latest === null ? null : resolveSheet(pack.manifest);
  if (latest === null || !resolved) return entries;
  const t0 = Date.parse(pack.manifest.clock.t0);
  let at: number | null = null;
  const others: number[] = [];
  const said = buildCandidates(resolved.sheet, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta)).filter((candidate) => candidate.slot === "blood_loss" && candidate.source !== "monitor" && !/\b(?:expected|anticipated|estimated|predicted|likely|planned|allowable)\b/i.test(candidate.text));
  for (const candidate of [...said].sort((a, b) => (b.t_rel_ms ?? 0) - (a.t_rel_ms ?? 0))) {
    const ml = parseEblMl(candidate.text);
    if (ml === null) continue;
    if (ml === latest && at === null && candidate.t_rel_ms !== null) at = t0 + candidate.t_rel_ms;
    else if (ml !== latest && !others.includes(ml)) others.push(ml);
  }
  return entries.map((entry) => (entry.source === "heard" && entry.ml !== null ? { ...entry, at, ...(others.length ? { also: others } : {}) } : entry));
}
