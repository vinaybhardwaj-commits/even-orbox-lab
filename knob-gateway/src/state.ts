import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export type SeqInfo = { caseId: string; ids: string[] };
const KEEP = 2000;

/** seq -> { caseId, ids } per device, one JSON file per device in the state directory (written whole, then renamed). Holds ids and case ids only. */
export function createSeqStore(dir: string) {
  const loaded = new Map<string, Map<number, SeqInfo>>();
  const writes = new Map<string, Promise<unknown>>();

  async function table(device: string): Promise<Map<number, SeqInfo>> {
    const held = loaded.get(device);
    if (held) return held;
    const map = new Map<number, SeqInfo>();
    try {
      const parsed = JSON.parse(await readFile(join(dir, `${device}.json`), "utf8")) as { seqs?: Record<string, SeqInfo> };
      for (const [key, value] of Object.entries(parsed.seqs ?? {})) if (value && typeof value.caseId === "string" && Array.isArray(value.ids)) map.set(Number(key), { caseId: value.caseId, ids: value.ids.filter((id) => typeof id === "string") });
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    loaded.set(device, map);
    return map;
  }

  return {
    async get(device: string, seq: number): Promise<SeqInfo | undefined> { return (await table(device)).get(seq); },
    async put(device: string, seq: number, info: SeqInfo): Promise<void> {
      const map = await table(device);
      map.delete(seq);
      map.set(seq, info);
      while (map.size > KEEP) map.delete(map.keys().next().value as number);
      const write = (writes.get(device) ?? Promise.resolve()).then(async () => {
        await mkdir(dir, { recursive: true });
        const target = join(dir, `${device}.json`);
        const tmp = `${target}.${randomBytes(4).toString("hex")}.tmp`;
        await writeFile(tmp, JSON.stringify({ v: 1, seqs: Object.fromEntries(map) }), { encoding: "utf8", mode: 0o600 });
        await rename(tmp, target);
      });
      writes.set(device, write.catch(() => undefined));
      await write;
    },
  };
}
export type SeqStore = ReturnType<typeof createSeqStore>;
