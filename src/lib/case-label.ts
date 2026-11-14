/**
 * A case label as it is shown to a doctor: no camera maker. The film of an open case is "Operation light camera", whatever maker the pack names.
 */
export function plainCaseLabel(label: string): string {
  return label.replace(/\b(?:mindray\s+)?hy-?led\s+light camera\b/gi, "Operation light camera").replace(/\b(?:mindray\s+)?hy-?led\b/gi, "Operation light").replace(/\s{2,}/g, " ").trim();
}
