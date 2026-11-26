import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

/** What is kept per seq: the case, the entry time `t` and a hash `h` of the body that was sent (so a reused seq is told from a resend), and the ids written. */
export type SeqInfo = { caseId: string; ids: string[]; t?: string; h?: string; /** Epoch ms of the store (for the 10 s void of a closed case). */ at?: number };
const KEEP = 2000;

/** seq -> { caseId, ids } per device, one JSON file per device in the state directory (written whole, then renamed). Holds ids and case ids only. */
export function createSeqStore(dir: string, warn: (line: Record<string, unknown>) => void = () => undefined) {
  const loaded = new Map<string, Map<number, SeqInfo>>();
  const writes = new Map<string, Promise<unknown>>();

  async function table(device: string): Promise<Map<number, SeqInfo>> {
    const held = loaded.get(device);
    if (held) return held;
    const map = new Map<number, SeqInfo>();
    const file = join(dir, `${device}.json`);
    let text: string | null = null;
    try { text = await readFile(file, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") warn({ ev: "state-unreadable", device }); /* start empty: the record's `from` still guards */ }
    if (text !== null) {
      try {
        const parsed = JSON.parse(text) as { seqs?: unknown };
        if (!parsed || typeof parsed !== "object" || !parsed.seqs || typeof parsed.seqs !== "object" || Array.isArray(parsed.seqs)) throw new Error("shape");
        for (const [key, value] of Object.entries(parsed.seqs as Record<string, SeqInfo>)) {
          if (value && typeof value.caseId === "string" && Array.isArray(value.ids)) {
            map.set(Number(key), { caseId: value.caseId, ids: value.ids.filter((id) => typeof id === "string"), ...(typeof value.t === "string" ? { t: value.t } : {}), ...(typeof value.h === "string" ? { h: value.h } : {}), ...(typeof value.at === "number" && Number.isFinite(value.at) ? { at: value.at } : {}) });
          }
        }
      } catch {
        // A damaged state file is moved aside (never deleted) and the device starts empty; the record's `from` check still stops double writes.
        const aside = `${file}.bad-${Date.now()}`;
        try { await rename(file, aside); } catch { /* the next write replaces the file */ }
        warn({ ev: "state-moved-aside", device });
      }
    }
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
