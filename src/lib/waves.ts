import "server-only";
import { readFile, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { privateCaseBase } from "./read-case";
import { validIndex, WAVE_CHUNK, WAVE_ID, type WaveIndex } from "./wave-types";

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

async function packBase(caseId: string): Promise<string | null> {
  if (!SAFE_ID.test(caseId)) return null;
  const priv = await privateCaseBase(caseId);
  if (priv) return priv;
  try {
    const index = JSON.parse(await readFile(join(process.cwd(), "public", "cases", "index.json"), "utf8")) as { cases: string[] };
    return index.cases.includes(caseId) ? join(process.cwd(), "public", "cases", caseId) : null;
  } catch {
    return null;
  }
}

/** The real tracks/waves folder of a pack, only if it stays inside the pack. */
async function wavesRoot(caseId: string): Promise<string | null> {
  const base = await packBase(caseId);
  if (!base) return null;
  try {
    const pack = await realpath(base);
    const root = await realpath(join(base, "tracks", "waves"));
    return root.startsWith(pack + sep) ? root : null;
  } catch {
    return null;
  }
}

export async function readWaveIndex(caseId: string): Promise<WaveIndex | null> {
  const root = await wavesRoot(caseId);
  if (!root) return null;
  try {
    const file = await realpath(join(root, "index.json"));
    if (!file.startsWith(root + sep)) return null;
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    return validIndex(value) ? value : null;
  } catch {
    return null;
  }
}

/** Bytes of one minute chunk of one channel, or null. Channel and chunk names are validated; nothing outside tracks/waves is read. */
export async function readWaveChunk(caseId: string, channel: string, chunk: string): Promise<Buffer | null> {
  if (!WAVE_ID.test(channel) || !WAVE_CHUNK.test(chunk)) return null;
  const index = await readWaveIndex(caseId);
  if (!index || !index.channels.some((item) => item.id === channel)) return null;
  const root = await wavesRoot(caseId);
  if (!root) return null;
  try {
    const file = await realpath(join(root, channel, `${chunk}.bin`));
    if (!file.startsWith(root + sep)) return null;
    if (!(await stat(file)).isFile()) return null;
    return await readFile(file);
  } catch {
    return null;
  }
}
