/** Empty or whitespace text_en counts as absent. */
export function hasEnglish(line: { text_en?: string }): boolean {
  return Boolean(line.text_en?.trim());
}

/** The English rendering when there is one, else the original. */
export function englishText(line: { text: string; text_en?: string }): string {
  return hasEnglish(line) ? (line.text_en as string) : line.text;
}
