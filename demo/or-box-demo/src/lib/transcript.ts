/** Empty or whitespace text_en counts as absent. */
export function hasEnglish(line: { text_en?: string }): boolean {
  return Boolean(line.text_en?.trim());
}

/** The English rendering when there is one, else the original. */
export function englishText(line: { text: string; text_en?: string }): string {
  return hasEnglish(line) ? (line.text_en as string) : line.text;
}

type Tagged = { kind?: string };

/** True when the pipeline tagged any line of this transcript. */
export function hasKinds(lines: Tagged[]): boolean {
  return lines.some((line) => Boolean(line.kind));
}

export function isClinical(line: Tagged): boolean {
  return line.kind === "clinical";
}

/** Kinds shown as a small word in the All speech view. */
export function kindWord(line: Tagged): string | null {
  return line.kind && line.kind !== "clinical" && line.kind !== "untagged" ? line.kind : null;
}

/** "haemostasis/blood loss" and "positioning_prep" read as plain words. */
export function topicLabel(topic: string | undefined): string {
  return (topic ?? "").replace(/[_]+/g, " ").trim();
}

const ROLE_LABELS: Record<string, string> = {
  surgeon: "Surgeon",
  assistant_surgeon: "Assistant",
  anaesthetist: "Anaesthetist",
  scrub_nurse: "Scrub nurse",
  circulating_nurse: "Circulating nurse",
  technician: "Technician",
  patient: "Patient",
};

/** Theatre role for a transcript line. Empty for speaker_N, unknown, empty or anything else: no label is better than a number. */
export function speakerLabel(role: string | undefined): string {
  return ROLE_LABELS[(role ?? "").trim().toLowerCase()] ?? "";
}

/** "Surgeon: " before quoted speech, or nothing when the role is not a theatre role. */
export function speakerPrefix(role: string | undefined): string {
  const label = speakerLabel(role);
  return label ? `${label}: ` : "";
}

/** Window after a line ends in which it is still the "now" line. */
export const NOW_LINGER_MS = 45000;

/**
 * The line the Even Scribe NOW line shows at case time t: the line whose span contains t (the latest to start),
 * else the most recent line that ended within the last 45 s. Never a line that starts after t.
 */
export function nowLine<T extends { t_rel_ms: number; t_end_ms?: number }>(lines: T[], t: number): T | undefined {
  const endOf = (line: T) => Math.max(line.t_rel_ms, line.t_end_ms ?? line.t_rel_ms);
  const started = lines.filter((line) => line.t_rel_ms <= t);
  const holding = started.filter((line) => endOf(line) >= t);
  if (holding.length) return holding.reduce((best, line) => (line.t_rel_ms >= best.t_rel_ms ? line : best));
  const recent = started.filter((line) => t - endOf(line) <= NOW_LINGER_MS);
  return recent.length ? recent.reduce((best, line) => (endOf(line) >= endOf(best) ? line : best)) : undefined;
}
