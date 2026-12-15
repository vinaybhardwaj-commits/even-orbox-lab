import "server-only";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { privateCaseBase } from "./read-case";
import { validIndex, WAVE_CHUNK, WAVE_ID, type WaveChannel, type WaveIndex } from "./wave-types";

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

/**
 * A channel's real data span: from the start of its first minute file to the end of the data in its last minute file (the index carries the whole
 * case for every channel, also one recorded for two minutes). Never wider than the index's own span. A channel with no files keeps the index span.
 */
async function realSpan(root: string, channel: WaveChannel, chunkS: number): Promise<WaveChannel> {
  try {
    const dir = await realpath(join(root, channel.id));
    if (!dir.startsWith(root + sep)) return channel;
    const minutes = (await readdir(dir)).flatMap((name) => (/^\d{5}\.bin$/.test(name) ? [Number(name.slice(0, 5))] : [])).sort((a, b) => a - b);
    if (!minutes.length) return channel;
    const last = minutes[minutes.length - 1];
    const size = (await stat(join(dir, `${String(last).padStart(5, "0")}.bin`))).size;
    const t0 = Math.max(channel.t0_rel_ms, minutes[0] * chunkS * 1000);
    const t1 = Math.min(channel.t1_rel_ms, last * chunkS * 1000 + Math.floor(size / 2) * (1000 / channel.rate_hz));
    return t1 > t0 ? { ...channel, t0_rel_ms: t0, t1_rel_ms: Math.ceil(t1) } : channel;
  } catch {
    return channel;
  }
}

export async function readWaveIndex(caseId: string): Promise<WaveIndex | null> {
  const root = await wavesRoot(caseId);
  if (!root) return null;
  try {
    const file = await realpath(join(root, "index.json"));
    if (!file.startsWith(root + sep)) return null;
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!validIndex(value)) return null;
    return { ...value, channels: await Promise.all(value.channels.map((channel) => realSpan(root, channel, value.chunk_s))) };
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
