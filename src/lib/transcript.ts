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
