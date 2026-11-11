/** Caption provenance line: "Captions · <model>". No usable model name => no line. */
export function captionModelLine(model: string | null | undefined): string | null {
  const name = model?.trim() ?? "";
  if (!name || /^placeholder(-demo)?$/i.test(name)) return null;
  return `Captions · ${name}`;
}
