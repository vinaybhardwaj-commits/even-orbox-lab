// The lines the Surgeon note agent has said to a person (an answer, a reading of a section, a question of the missing-items pass). The speech route voices only a line a sheet or the agent may speak
// (surgeonLines): the lines this agent returned lately are remembered here, in this server process, for ten minutes, so the page can have them spoken and nothing else can.
// Kept on globalThis because the reply route and the speech route are separate bundles.

const TTL_MS = 10 * 60 * 1000;
const MAX = 300;
const store = globalThis as typeof globalThis & { __orboxSaid?: Map<string, number> };
const said = () => (store.__orboxSaid ??= new Map<string, number>());

export function rememberSaid(text: string | null | undefined): void {
  if (!text) return;
  const map = said();
  const now = Date.now();
  for (const [line, until] of map) if (until < now) map.delete(line);
  while (map.size >= MAX) map.delete(map.keys().next().value as string);
  map.set(text, now + TTL_MS);
}

export const wasSaid = (text: string): boolean => (said().get(text) ?? 0) > Date.now();
