/** The honest provenance line shown whenever film captions are available. Never names a placeholder as a model. */
export function captionModelLine(model: string | null | undefined): string {
  const name = model?.trim() ?? "";
  if (!name) return "Film read by an unnamed model · not verified by a surgeon";
  if (/^placeholder(-demo)?$/i.test(name)) return "Placeholder captions · no model read this film";
  return `Film read by ${name} · not verified by a surgeon`;
}
